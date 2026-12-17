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
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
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
  buildTeamBrief,
  modeChangeNote,
  iterationMessages,
  nearReserve,
  decideReserveRoute,
  LEAD_BALANCE_GAIN,
  LEAD_SWITCH_COOLDOWN,
  parseDecisions,
  parseLeadStatus,
  pickBalanced,
  pluralize,
  resolveRoleTargets,
  sameLead,
  sameSelection,
  type FlywheelConfig,
} from "./flywheelModel";
import {
  blocksCompletion,
  collectChecks,
  continuationReason,
  failureStreaks,
} from "./flywheelChecks";
import { isRunnable, readQuota, selectionTier, similarTierCandidates } from "./flywheelQuota";
import { leadForTurn, routingHeads, teamModels } from "./flywheelRouting";
import { describeSelection, routeSubagents } from "./flywheelSend";
import {
  requestAcceptance,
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
function reserveCandidates(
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
  return [...roleModels, ...similarTierCandidates(entries, lead)];
}

/** Models the lead may hand off to for balance: approved fallbacks, else the lead's tier elsewhere. */
function leadBalanceCandidates(
  config: FlywheelConfig,
  entries: ReadonlyArray<ProviderInstanceEntry>,
  lead: ModelSelection,
): ModelSelection[] {
  if (config.fallbacks.length === 0) return similarTierCandidates(entries, lead, true);
  const leadTier = selectionTier(entries, lead);
  return config.fallbacks.filter(
    (selection) => isRunnable(entries, selection) && selectionTier(entries, selection) <= leadTier,
  );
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
  // A delayed projection may still end with the previous iteration's reply.
  const expectedPrompt =
    run && run.iteration > 1
      ? `flywheel:${run.threadId}:${run.startedAt}:${run.iteration}`
      : run?.startMessageId;
  const anchor = messages.findLastIndex(
    (message) =>
      message.role === "user" &&
      (expectedPrompt ? String(message.id) === expectedPrompt : FLYWHEEL_PROMPT.test(message.text)),
  );
  const { interruptedByUser, replies } = iterationMessages(
    messages,
    anchor,
    run?.handledMessageIds ?? [],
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
    (interruptedByUser || isUnfinished(promptRunStatus));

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
      if (
        !live ||
        live.status !== "running" ||
        live.startedAt !== run?.startedAt ||
        live.iteration !== run.iteration
      )
        return;
      if (interruptedByUser && !live.resumeRequested) {
        const detail = m(
          msg("Paused after your message. Resume when you want the lead to continue."),
        );
        store.updateRun(threadKey, () =>
          withEvent(
            withStatus({ ...live, statusDetail: detail }, "paused"),
            "Paused for review",
            detail,
          ),
        );
        return;
      }
      const acting =
        !interruptedByUser &&
        shouldAct &&
        latest !== undefined &&
        latestId !== null &&
        !live.handledMessageIds.includes(latestId);
      const stopped =
        (acting && isUnfinished(latestRunStatus)) || (shouldPause && !live.resumeRequested);
      if (!acting && !live.resumeRequested && !stopped) return;
      const config = live.config ?? store.config;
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
      const updated =
        Boolean(live.pendingNote) || (live.sentAutonomy ?? live.autonomy) !== live.autonomy;
      const reset = live.resumeRequested || updated;
      const commands = (projection?.turnItems ?? []).flatMap((item) =>
        item.type === "command_execution" || item.type === "file_change" ? [item] : [],
      );
      const replyRuns = new Set(replies.map((reply) => reply.runId).filter((id) => id != null));
      const evidence = commands.filter((item) => item.runId !== null && replyRuns.has(item.runId));
      const checks = collectChecks(live.checks ?? [], evidence, commands);
      const failures = reset
        ? []
        : failureStreaks(live.failureStreaks ?? [], commands, collectChecks([], evidence));
      const repeatedFailures = Math.max(0, ...failures.map((entry) => entry.count));
      const missingStatuses = !reset && !status ? (live.missingStatuses ?? 0) + 1 : 0;
      next = { ...next, checks, failureStreaks: failures, missingStatuses };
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
      if (stopped) {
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
      // Resume or Continue in Build asked for more work, so a reply that said it was done
      // (sent before the user asked) does not end the session again.
      const finished = !reset;
      if (finished && status?.status === "complete" && blocksCompletion(checks)) {
        const reason = m(
          msg("Review failed or outdated checks in Verification, then resume to rerun them."),
        );
        update(() =>
          withEvent(
            withStatus({ ...next, statusDetail: reason }, "paused"),
            "Paused for review",
            reason,
          ),
        );
        return;
      }
      if (finished && status?.status === "exhausted")
        return end("The lead found no further meaningful work.");
      if (
        finished &&
        status?.status === "complete" &&
        (live.deadlineAt === null || timeUp || capped)
      ) {
        const review = requestAcceptance(next);
        if (review !== next) return update(() => review);
        return end("The lead reported completion. Review the results before relying on them.");
      }
      if (timeUp) return end("Time limit reached.");
      if (capped) return end(`Reached ${pluralize(live.maxIterations, "iteration")}.`);

      if (missingStatuses >= 2 || repeatedFailures >= 4) {
        const reason =
          missingStatuses >= 2
            ? "Two replies had no status. Review the latest reply before resuming."
            : "The same check failed in four consecutive iterations. Review the failures before resuming.";
        update(() =>
          withEvent(
            withStatus({ ...next, statusDetail: reason }, "paused"),
            "Paused for review",
            reason,
          ),
        );
        return;
      }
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
      const iteration = live.iteration + 1;
      const read = (selection: ModelSelection) =>
        readQuota(selection, (providers ?? []) as ServerProvider[], sources, now);
      const notes: string[] = [];
      if (repeatedFailures === 2)
        notes.push("The same check failed twice. Reconsider the approach before retrying.");
      if (repeatedFailures === 3)
        notes.push("The check failed again. Diagnose the cause independently before retrying.");
      if (missingStatuses)
        notes.push("Your last reply omitted its status. Include the required status line.");
      const remainingMinutes = live.deadlineAt === null ? null : (live.deadlineAt - now) / 60_000;
      const endingSoon =
        (remainingMinutes !== null && remainingMinutes < 15) ||
        (live.maxIterations > 0 && iteration >= live.maxIterations - 1);
      // A planned handoff still has to be worth it: half the planning gap, so it rarely flips.
      const handoff =
        live.handoffTo &&
        config.balanceUsage &&
        !endingSoon &&
        route.kind === "keep" &&
        isRunnable(entries, live.handoffTo)
          ? pickBalanced({
              current: live.lead,
              candidates: [live.handoffTo],
              reserves: config.reserves,
              read,
              minGain: LEAD_BALANCE_GAIN / 2,
              now,
            })
          : null;
      if (route.kind === "switch") {
        next = withEvent(
          {
            ...next,
            lead: route.to,
            lowEffort: false,
            handoffTo: null,
            leadSwitchIteration: iteration,
          },
          `Switched lead to ${label(route.to)}`,
          `${route.reason} It draws on separate quota.`,
        );
        notes.push(
          `The lead model changed to ${label(route.to)} because the previous model reached its usage reserve. Continue from the conversation so far.`,
        );
      } else if (handoff) {
        next = withEvent(
          {
            ...next,
            lead: handoff.selection,
            lowEffort: false,
            handoffTo: null,
            leadSwitchIteration: iteration,
          },
          `Switched lead to ${label(handoff.selection)}`,
          "Balancing usage. The previous lead wrote a handoff note.",
        );
        notes.push(
          `The lead model changed to ${label(handoff.selection)} to balance usage across providers. Continue from the previous lead's handoff note and the conversation so far.`,
        );
      } else {
        if (live.handoffTo) {
          next = withEvent(
            { ...next, handoffTo: null },
            "Lead handoff cancelled",
            "The usage gap closed, the run is nearly over, or that provider is unavailable.",
          );
          notes.push("The planned lead change was cancelled; you continue as the lead.");
        }
        const pick =
          config.balanceUsage &&
          !endingSoon &&
          iteration - (live.leadSwitchIteration ?? 0) >= LEAD_SWITCH_COOLDOWN
            ? pickBalanced({
                current: live.lead,
                candidates: leadBalanceCandidates(config, entries, live.lead),
                reserves: config.reserves,
                read,
                minGain: LEAD_BALANCE_GAIN,
                now,
              })
            : null;
        if (pick) {
          next = withEvent(
            { ...next, handoffTo: pick.selection },
            `Lead handoff planned to ${label(pick.selection)}`,
            `It has ${Math.round(pick.to.points)} points above its reserve; the lead has ${Math.round(pick.from.points)}. The switch happens after this iteration.`,
          );
          notes.push(
            `After this iteration the lead moves to ${label(pick.selection)} to balance usage. End this reply with a short handoff note for the next lead: what is done, what is in progress, the plan, and open decisions.`,
          );
        }
      }

      // Subagent models per strength, from every provider's usage left, refreshed each iteration.
      const routing = routeSubagents({
        config,
        lead: next.lead,
        entries,
        providers: (providers ?? []) as ServerProvider[],
        sources,
        now,
      });
      const models = routing === null ? null : teamModels(routing, label);
      const previous = live.subagentModels ?? null;
      const changed =
        routing === null || previous === null
          ? []
          : routingHeads(routing).filter(({ strength, pick }) => {
              const before = previous[strength][0];
              return before === undefined || !sameSelection(before.selection, pick.selection);
            });
      if (changed.length > 0)
        next = withEvent(
          next,
          "Subagent models updated",
          changed
            .map(
              ({ strength, pick }) =>
                `${strength}: ${label(pick.selection)}, ${
                  pick.room === null
                    ? "no usage reported"
                    : `${Math.round(pick.room.points)} points above reserve`
                }${pick.effort ? `, ${pick.effort} reasoning` : ""}`,
            )
            .join("\n"),
        );
      next = { ...next, subagentModels: models };
      const describe = (selection: ModelSelection) => describeSelection(entries, selection);
      // The run keeps its own mode (switched from the bar), not the next session's setting.
      const mode = live.autonomy ?? "build";
      const sentMode = live.sentAutonomy ?? mode;
      if (mode !== sentMode) {
        next = { ...next, sentAutonomy: mode };
        notes.push(modeChangeNote(mode));
      }
      const briefFor = (autonomy: typeof mode, picked: typeof models) => {
        const runConfig = { ...config, autonomy };
        return buildTeamBrief({
          config: runConfig,
          roles: resolveRoleTargets({ config: runConfig, lead: next.lead, describe }),
          models: picked,
        });
      };
      // Runs from before briefs were stored resend theirs once, so later edits are compared.
      const baseline = live.teamBrief ?? "";
      const brief = briefFor(mode, models);
      if (brief !== baseline) {
        // Mode switches and model refreshes also rewrite the brief; only the user's edits log this.
        if (live.teamBrief != null && briefFor(sentMode, previous) !== baseline)
          next = withEvent(
            next,
            "Settings changed",
            "Sent your subagent and team changes to the lead.",
          );
        next = { ...next, teamBrief: brief };
        notes.push(
          `The team settings or subagent models changed. This replaces the Subagents and Team sections from the start of the session:\n${brief}`,
        );
      }

      const lowEffort =
        route.kind === "keep" && !handoff
          ? route.lowEffort
          : config.reserves.reduceEffort && nearReserve(read(next.lead), config.reserves);
      next = { ...next, lowEffort };
      if (lowEffort && !live.lowEffort) {
        next = withEvent(
          next,
          "Conserving quota",
          "A usage window is within five points of its reserve.",
        );
      }
      if (next.lowEffort)
        notes.push(
          "Quota is close to its reserve: prefer lighter steps and delegate routine work to cheaper models.",
        );

      if (live.pendingNote) {
        notes.unshift(
          `The user updated this session; it takes precedence over earlier instructions.\n${live.pendingNote}`,
        );
        next = { ...next, pendingNote: null };
      }
      if (!sameSelection(live.lead, next.lead)) {
        notes.push(
          JSON.stringify({
            objective: live.objective,
            iteration,
            recentDecisions: next.decisions.slice(0, 5).map(({ what, why }) => ({ what, why })),
            observedChecks: checks.map(({ name, result }) => ({ name, result })),
            previousStatus: status?.status,
          }),
        );
      }
      const note = notes.length ? notes.join("\n") : null;

      // The iteration is recorded before it is sent, and its command id is fixed per run and
      // iteration, so a second tab or a repeated effect resolves to the same server command.
      const sendKey = `flywheel:${live.threadId}:${live.startedAt}:${iteration}`;
      next = withEvent(
        { ...next, iteration },
        `Iteration ${iteration}`,
        continuationReason({
          resume: Boolean(live.resumeRequested),
          updated,
          status: status?.status,
          detail: status?.detail ?? null,
        }),
      );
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
              remainingMinutes,
              note,
              consult: live.autonomy === "consult",
            }),
            attachments: [],
          },
          modelSelection: leadForTurn(next.lead, entries, next.lowEffort),
          runtimeMode: shell.runtimeMode,
          interactionMode: DEFAULT_INTERACTION_MODE,
          dispatchMode: "queue",
        },
      }).then((result) => {
        if (result._tag !== "Failure") return;
        // Nothing was sent, so the iteration does not count toward the cap.
        store.updateRun(threadKey, (current) => {
          if (current.startedAt !== live.startedAt) return current;
          // Nothing reached the lead, so the next attempt decides model moves and resends team
          // and mode changes afresh, even if the user paused while the send was pending.
          const unsent: FlywheelRun = {
            ...current,
            iteration: current.iteration === iteration ? iteration - 1 : current.iteration,
            ...(sameLead(current.lead, next.lead)
              ? {
                  lowEffort: live.lowEffort,
                  lead: live.lead,
                  handoffTo: live.handoffTo ?? null,
                  leadSwitchIteration: live.leadSwitchIteration ?? 0,
                }
              : {}),
            subagentModels: live.subagentModels ?? null,
            teamBrief: live.teamBrief ?? null,
            sentAutonomy: sentMode,
            // The user's update was never sent; keep it for the retry.
            pendingNote: [live.pendingNote, current.pendingNote].filter(Boolean).join("\n") || null,
          };
          if (current.status !== "running") return unsent;
          return withEvent(
            withStatus(
              { ...unsent, statusDetail: "Could not start the next iteration." },
              "paused",
            ),
            "Paused: send failed",
            "Resume from the Flywheel panel to retry.",
          );
        });
      });
    };
    void withRunLock(threadKey, act);
  }, [
    run,
    shell,
    interruptedByUser,
    shouldAct,
    shouldResume,
    shouldPause,
    latest,
    latestId,
    latestRunStatus,
    promptRunStatus,
    replies,
    projection,
    providers,
    sources,
    threadKey,
    startTurn,
  ]);

  return null;
}
