import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import {
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2RunStatus,
  type ServerProvider,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";

import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../providerInstances";
import { useServerConfigs, useThreadProjection, useThreadShell } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "../types";
import {
  buildContinuationPrompt,
  decideReserveRoute,
  modelTier,
  parseDecisions,
  pickSimilarModel,
  parseLeadStatus,
  pluralize,
  type FlywheelConfig,
} from "./flywheelModel";
import { readQuota } from "./flywheelQuota";
import { describeSelection } from "./flywheelSend";
import {
  BLOCKED_EVENT_TITLE,
  useFlywheelStore,
  withDecisions,
  withEvent,
  withHandled,
  withStatus,
  type FlywheelRun,
} from "./flywheelStore";

const EMPTY_SOURCES: UsageLimitSourceSnapshots = [];
const FLYWHEEL_PROMPT = /<flywheel-(session|iteration)/;

function isUnfinished(status: OrchestrationV2RunStatus | null) {
  return status === "interrupted" || status === "cancelled" || status === "failed";
}

/**
 * Every open tab runs a watcher. The lock lets one tab act at a time, and the rehydrate picks up
 * what another tab already wrote, so an iteration is sent once.
 */
async function withRunLock(threadKey: string, act: () => void) {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (locks === undefined) return act();
  await locks.request(`flywheel-run:${threadKey}`, async () => {
    await useFlywheelStore.persist.rehydrate();
    act();
  });
}

/**
 * Approved fallbacks first; otherwise role models, then each ready provider's model closest in
 * tier to the lead. Only providers this environment can run now qualify, so a switch never
 * targets a dead one.
 */
export function reserveCandidates(
  config: FlywheelConfig,
  entries: ReadonlyArray<ProviderInstanceEntry>,
  lead: ModelSelection,
): ModelSelection[] {
  const ready = entries.filter((entry) => entry.enabled && entry.isAvailable);
  const runnable = (selection: ModelSelection) =>
    ready.some((entry) => entry.instanceId === selection.instanceId);
  if (config.fallbacks.length > 0) return config.fallbacks.filter(runnable);
  const roleModels = config.roles.flatMap((role) =>
    role.enabled && role.model && runnable(role.model) ? [role.model] : [],
  );
  const leadModel = entries
    .find((entry) => entry.instanceId === lead.instanceId)
    ?.models.find((model) => model.slug === lead.model);
  const leadTier = modelTier(leadModel?.name ?? lead.model);
  const providerDefaults = ready.flatMap((entry) => {
    const model = pickSimilarModel(
      entry.models.filter((candidate) => !candidate.isCustom && !candidate.isLegacy),
      leadTier,
    );
    return model ? [{ instanceId: entry.instanceId, model: model.slug } as ModelSelection] : [];
  });
  return [...roleModels, ...providerDefaults];
}

/** Mounted once for the app. Each live run gets a watcher that acts between the lead's turns. */
export function FlywheelAutopilot() {
  const runKeys = useFlywheelStore(
    useShallow((state) =>
      Object.values(state.runs)
        .filter((run) => run.status === "running")
        .map((run) => run.threadKey),
    ),
  );
  return runKeys.map((key) => <FlywheelRunWatcher key={key} threadKey={key} />);
}

function FlywheelRunWatcher({ threadKey }: { readonly threadKey: string }) {
  const run = useFlywheelStore((state) => state.runs[threadKey] ?? null);
  const ref = run ? scopeThreadRef(run.environmentId, run.threadId) : null;
  const shell = useThreadShell(ref);
  const projection = useThreadProjection(ref)?.projection ?? null;
  const providersByEnvironment = useEnvironmentProviders();
  const serverConfigs = useServerConfigs();
  const providers = run ? (providersByEnvironment.get(run.environmentId) ?? null) : null;
  const sources =
    (run ? serverConfigs.get(run.environmentId)?.usageLimitSources : undefined) ?? EMPTY_SOURCES;
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  // A lead that delegated parks at idle while its subagents work; the wake-up turn comes later.
  const busy =
    shell === null ||
    threadRuntimeIsActive(shell.runtime) ||
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput ||
    shell.pendingSubagentRequest != null ||
    (shell.runningSubagentCount ?? 0) > 0 ||
    backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks);
  const messages = projection?.messages ?? [];
  const runs = projection?.runs ?? [];
  // A Flywheel prompt still in the queue is the next iteration; sending another would duplicate it.
  const flywheelQueued = runs.some(
    (candidate) =>
      candidate.status === "queued" &&
      messages.some(
        (message) => message.id === candidate.userMessageId && FLYWHEEL_PROMPT.test(message.text),
      ),
  );
  // Count only this run's messages: from the one that carried its contract, after the latest
  // Flywheel prompt. Until that message lands in the projection, nothing counts.
  const start =
    run?.startMessageId === undefined
      ? 0
      : messages.findIndex((message) => String(message.id) === run.startMessageId);
  const anchor =
    start < 0
      ? -1
      : messages.findLastIndex(
          (message, index) =>
            index >= start && message.role === "user" && FLYWHEEL_PROMPT.test(message.text),
        );
  const replies =
    anchor < 0
      ? []
      : messages
          .slice(anchor + 1)
          .filter(
            (message) =>
              message.role === "assistant" &&
              !message.streaming &&
              !(run?.handledMessageIds.includes(String(message.id)) ?? false),
          );
  const latest = replies.at(-1);
  const latestId = latest ? String(latest.id) : null;
  const runStatusOf = (messageId: string | undefined) =>
    messageId === undefined
      ? null
      : (runs.find((candidate) => String(candidate.userMessageId) === messageId)?.status ?? null);
  const latestRunStatus =
    latest?.runId == null
      ? null
      : (runs.find((candidate) => candidate.id === latest.runId)?.status ?? null);
  // The turn that carried the latest Flywheel prompt stopped without a reply (a cancel or restart).
  const promptRunStatus =
    anchor < 0 || latest !== undefined ? null : runStatusOf(String(messages[anchor]?.id));
  const waiting = busy || flywheelQueued;
  const shouldAct = run !== null && run.status === "running" && !waiting && latest !== undefined;
  const shouldResume =
    run !== null && run.status === "running" && run.resumeRequested === true && !waiting;
  const shouldPause =
    run !== null &&
    run.status === "running" &&
    !waiting &&
    run.resumeRequested !== true &&
    isUnfinished(promptRunStatus);

  // Every path below marks the reply handled, clears resumeRequested or leaves "running" before
  // returning, so a re-run from a dependency change exits at the guard instead of sending twice.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the lead's finished turn is external state; acting on it sends the next iteration to the server
  useEffect(() => {
    if (!run || !shell || (!shouldAct && !shouldResume && !shouldPause)) return;
    // Reads the run again under the lock: the render that scheduled this may be stale
    // (a StrictMode re-run, a second tab, or a reply this tab already handled).
    const act = () => {
      const store = useFlywheelStore.getState();
      const live = store.runs[threadKey];
      if (!live || live.status !== "running") return;
      const acting =
        shouldAct &&
        latest !== undefined &&
        latestId !== null &&
        !live.handledMessageIds.includes(latestId);
      const stopped =
        (acting && isUnfinished(latestRunStatus)) || (shouldPause && !live.resumeRequested);
      if (!acting && !live.resumeRequested && !stopped) return;
      const config = store.config;
      const entries = deriveProviderInstanceEntries((providers ?? []) as ServerProvider[]);
      const label = (selection: ModelSelection) => {
        const described = describeSelection(entries, selection);
        return `${described.providerLabel} · ${described.modelLabel}`;
      };
      const update = (next: (current: FlywheelRun) => FlywheelRun) =>
        store.updateRun(threadKey, next);

      const status = acting ? parseLeadStatus(latest.text) : null;
      let next: FlywheelRun = acting
        ? replies
            .filter((reply) => !live.handledMessageIds.includes(String(reply.id)))
            .reduce(
              (current, reply) =>
                withDecisions(withHandled(current, String(reply.id)), parseDecisions(reply.text)),
              live,
            )
        : live;
      if (live.resumeRequested) next = { ...next, resumeRequested: false };
      const now = Date.now();
      const timeUp = live.deadlineAt !== null && now >= live.deadlineAt;
      const capped = live.maxIterations > 0 && live.iteration >= live.maxIterations;
      const end = (reason: string) =>
        update(() =>
          withEvent(
            withStatus({ ...next, statusDetail: reason }, "ended"),
            "Session ended",
            reason,
          ),
        );

      if (status?.status === "blocked") {
        update(() =>
          withEvent(
            withStatus({ ...next, statusDetail: status.detail ?? "The lead needs you." }, "paused"),
            BLOCKED_EVENT_TITLE,
            status.detail,
          ),
        );
        return;
      }
      if (status === null && stopped) {
        const detail =
          (acting ? latestRunStatus : promptRunStatus) === "failed"
            ? "The last turn failed before it finished."
            : "The last turn was stopped before it finished.";
        update(() =>
          withEvent(
            withStatus({ ...next, statusDetail: detail }, "paused"),
            "Paused: turn did not finish",
            "Resume from the Flywheel panel to send the next iteration.",
          ),
        );
        return;
      }
      if (status?.status === "exhausted") return end("The lead found no further meaningful work.");
      if (status?.status === "complete" && live.deadlineAt === null)
        return end("Objective complete and verified.");
      if (timeUp) return end("Time limit reached.");
      if (capped) return end(`Reached ${pluralize(live.maxIterations, "iteration")}.`);

      const route = decideReserveRoute({
        current: live.lead,
        candidates: reserveCandidates(config, entries, live.lead),
        reserves: config.reserves,
        read: (selection) =>
          readQuota(selection, (providers ?? []) as ServerProvider[], sources, now),
        label,
        allowUnknown: config.fallbacks.length > 0,
      });
      if (route.kind === "pause") {
        update(() =>
          withEvent(
            withStatus({ ...next, statusDetail: route.reason }, "paused"),
            "Paused at reserve",
            route.reason,
          ),
        );
        return;
      }
      if (route.kind === "ask") {
        update(() =>
          withEvent(
            withStatus(
              { ...next, statusDetail: route.reason, pendingSwitch: route.to },
              "awaitingApproval",
            ),
            `Approve a switch to ${label(route.to)}?`,
            route.reason,
          ),
        );
        return;
      }
      let note: string | null = null;
      if (route.kind === "switch") {
        next = withEvent(
          { ...next, lead: route.to, lowEffort: false },
          `Switched lead to ${label(route.to)}`,
          `${route.reason} It draws on separate quota.`,
        );
        note = `The lead model changed to ${label(route.to)} because the previous model reached its usage reserve. Continue from the conversation so far.`;
      } else if (route.lowEffort && !live.lowEffort) {
        next = withEvent(
          { ...next, lowEffort: true },
          "Conserving quota",
          "A usage window is within five points of its reserve.",
        );
      }
      if (next.lowEffort)
        note = `${note ? `${note} ` : ""}Quota is close to its reserve: prefer lighter steps and delegate routine work to cheaper models.`;

      if (live.pendingNote) {
        note = `The user updated this session; it takes precedence over earlier instructions.\n${live.pendingNote}${note ? `\n${note}` : ""}`;
        next = { ...next, pendingNote: null };
      }

      // The iteration is recorded before it is sent, and its command id is fixed per run and
      // iteration, so a second tab or a repeated effect resolves to the same server command.
      const iteration = live.iteration + 1;
      const sendKey = `flywheel:${live.threadId}:${live.startedAt}:${iteration}`;
      next = withEvent({ ...next, iteration }, `Iteration ${iteration}`, status?.detail ?? null);
      update(() => next);
      void startTurn({
        environmentId: live.environmentId,
        input: {
          commandId: CommandId.make(sendKey),
          threadId: live.threadId,
          message: {
            messageId: MessageId.make(sendKey),
            role: "user",
            text: buildContinuationPrompt({
              iteration,
              remainingMinutes: live.deadlineAt === null ? null : (live.deadlineAt - now) / 60_000,
              note,
              consult: live.autonomy === "consult",
            }),
            attachments: [],
          },
          modelSelection: next.lead,
          runtimeMode: shell.runtimeMode,
          interactionMode: DEFAULT_INTERACTION_MODE,
          dispatchMode: "queue",
        },
      }).then((result) => {
        if (result._tag !== "Failure") return;
        // Nothing was sent, so the iteration does not count toward the cap.
        store.updateRun(threadKey, (current) =>
          current.status !== "running"
            ? current
            : withEvent(
                withStatus(
                  {
                    ...current,
                    iteration: current.iteration === iteration ? iteration - 1 : current.iteration,
                    // The user's update was never sent; keep it for the retry.
                    pendingNote:
                      [live.pendingNote, current.pendingNote].filter(Boolean).join("\n") || null,
                    statusDetail: "Could not start the next iteration.",
                  },
                  "paused",
                ),
                "Paused: send failed",
                "Resume from the Flywheel panel to retry.",
              ),
        );
      });
    };
    void withRunLock(threadKey, act);
  }, [
    run,
    shell,
    shouldAct,
    shouldResume,
    shouldPause,
    latest,
    latestId,
    latestRunStatus,
    promptRunStatus,
    replies,
    providers,
    sources,
    threadKey,
    startTurn,
  ]);

  return null;
}
