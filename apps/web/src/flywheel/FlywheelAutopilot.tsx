import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import type { ModelSelection, ServerProvider, UsageLimitSourceSnapshots } from "@t3tools/contracts";
import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";

import { newMessageId } from "~/lib/utils";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../providerInstances";
import { useServerConfigs, useThreadProjection, useThreadShell } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "../types";
import {
  buildContinuationPrompt,
  decideReserveRoute,
  parseDecisions,
  parseLeadStatus,
  type FlywheelConfig,
} from "./flywheelModel";
import { readQuota } from "./flywheelQuota";
import { describeSelection } from "./flywheelSend";
import {
  useFlywheelStore,
  withDecisions,
  withEvent,
  withHandled,
  type FlywheelRun,
} from "./flywheelStore";

const EMPTY_SOURCES: UsageLimitSourceSnapshots = [];

/** Approved fallbacks first; otherwise each other ready provider's first model, then role models. */
export function reserveCandidates(
  config: FlywheelConfig,
  entries: ReadonlyArray<ProviderInstanceEntry>,
): ModelSelection[] {
  if (config.fallbacks.length > 0) return [...config.fallbacks];
  const roleModels = config.roles.flatMap((role) =>
    role.enabled && role.model ? [role.model] : [],
  );
  const providerDefaults = entries
    .filter((entry) => entry.enabled && entry.isAvailable && entry.models.length > 0)
    .map(
      (entry) => ({ instanceId: entry.instanceId, model: entry.models[0]!.slug }) as ModelSelection,
    );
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

  const busy =
    shell === null ||
    threadRuntimeIsActive(shell.runtime) ||
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput;
  const messages = projection?.messages ?? [];
  // Only replies after the latest Flywheel prompt count, so older turns never trigger a send.
  const anchor = messages.findLastIndex(
    (message) => message.role === "user" && /<flywheel-(session|iteration)/.test(message.text),
  );
  const latest =
    anchor < 0
      ? undefined
      : messages
          .slice(anchor + 1)
          .findLast((message) => message.role === "assistant" && !message.streaming);
  const latestId = latest ? String(latest.id) : null;
  const shouldAct =
    run !== null &&
    run.status === "running" &&
    !busy &&
    latest !== undefined &&
    latestId !== null &&
    !run.handledMessageIds.includes(latestId);
  const shouldResume =
    run !== null && run.status === "running" && run.resumeRequested === true && !busy;

  // Every path below marks the reply handled or clears resumeRequested before returning,
  // so a re-run from a dependency change exits at the guard instead of sending twice.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the lead's finished turn is external state; acting on it sends the next iteration to the server
  useEffect(() => {
    if (!run || !shell || (!shouldAct && !shouldResume)) return;
    const store = useFlywheelStore.getState();
    const config = store.config;
    const entries = deriveProviderInstanceEntries((providers ?? []) as ServerProvider[]);
    const label = (selection: ModelSelection) => {
      const described = describeSelection(entries, selection);
      return `${described.providerLabel} · ${described.modelLabel}`;
    };
    const update = (next: (current: FlywheelRun) => FlywheelRun) =>
      store.updateRun(threadKey, next);

    const acting = shouldAct && latest !== undefined && latestId !== null;
    const status = acting ? parseLeadStatus(latest.text) : null;
    let next: FlywheelRun = acting
      ? withDecisions(withHandled(run, latestId), parseDecisions(latest.text))
      : { ...run, resumeRequested: false };
    if (acting && run.resumeRequested) next = { ...next, resumeRequested: false };
    const now = Date.now();
    const timeUp = run.deadlineAt !== null && now >= run.deadlineAt;
    const capped = run.maxIterations > 0 && run.iteration >= run.maxIterations;
    const end = (reason: string) =>
      update(() =>
        withEvent({ ...next, status: "ended", statusDetail: reason }, "Session ended", reason),
      );

    if (status?.status === "blocked") {
      update(() =>
        withEvent(
          { ...next, status: "paused", statusDetail: status.detail ?? "The lead needs you." },
          "Paused: lead is blocked",
          status.detail,
        ),
      );
      return;
    }
    if (status?.status === "exhausted") return end("The lead found no further meaningful work.");
    if (status?.status === "complete" && run.deadlineAt === null)
      return end("Objective complete and verified.");
    if (timeUp) return end("Time limit reached.");
    if (capped) return end(`Reached ${run.maxIterations} iterations.`);

    const route = decideReserveRoute({
      current: run.lead,
      candidates: reserveCandidates(config, entries),
      reserves: config.reserves,
      read: (selection) =>
        readQuota(selection, (providers ?? []) as ServerProvider[], sources, now),
      label,
      allowUnknown: config.fallbacks.length > 0,
    });
    if (route.kind === "pause") {
      update(() =>
        withEvent(
          { ...next, status: "paused", statusDetail: route.reason },
          "Paused at reserve",
          route.reason,
        ),
      );
      return;
    }
    if (route.kind === "ask") {
      update(() =>
        withEvent(
          {
            ...next,
            status: "awaitingApproval",
            statusDetail: route.reason,
            pendingSwitch: route.to,
          },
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
    } else if (route.lowEffort && !run.lowEffort) {
      next = withEvent(
        { ...next, lowEffort: true },
        "Conserving quota",
        "A usage window is within five points of its reserve.",
      );
    }
    if (next.lowEffort)
      note = `${note ? `${note} ` : ""}Quota is close to its reserve: prefer lighter steps and delegate routine work to cheaper models.`;

    const iteration = run.iteration + 1;
    next = withEvent({ ...next, iteration }, `Iteration ${iteration}`, status?.detail ?? null);
    update(() => next);
    void startTurn({
      environmentId: run.environmentId,
      input: {
        threadId: run.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: buildContinuationPrompt({
            iteration,
            remainingMinutes: run.deadlineAt === null ? null : (run.deadlineAt - now) / 60_000,
            note,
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
      store.updateRun(threadKey, (current) =>
        withEvent(
          { ...current, status: "paused", statusDetail: "Could not start the next iteration." },
          "Paused: send failed",
          "Resume from the Flywheel panel to retry.",
        ),
      );
    });
  }, [
    run,
    shell,
    shouldAct,
    shouldResume,
    latest,
    latestId,
    providers,
    sources,
    threadKey,
    startTurn,
  ]);

  return null;
}
