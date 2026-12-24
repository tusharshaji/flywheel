import * as DateTime from "effect/DateTime";
import type {
  EnvironmentId,
  FlywheelSession,
  ModelSelection,
  ThreadId,
  RuntimeMode,
} from "@t3tools/contracts";
import type { CheckResult, FailureStreak } from "./flywheelChecks.ts";
import { withoutCadenceChange } from "./flywheelModel.ts";
import type {
  FlywheelAutonomy,
  FlywheelConfig,
  FlywheelDecision,
  FlywheelProfileId,
  TeamModels,
} from "./flywheelModel.ts";
export type FlywheelRunStatus = "running" | "paused" | "awaitingApproval" | "ended";

export interface FlywheelRunEvent {
  readonly at: number;
  readonly iteration: number;
  readonly title: string;
  readonly detail: string | null;
}

export interface FlywheelRunDecision extends FlywheelDecision {
  readonly at: number;
  readonly iteration: number;
}

export interface FlywheelRun {
  readonly schemaVersion?: 1;
  readonly summary?: import("@t3tools/contracts").FlywheelSummary;
  readonly config?: FlywheelConfig;
  readonly buildRuntimeMode?: RuntimeMode;
  readonly reserveHolds?: NonNullable<FlywheelSession["reserveHolds"]>;
  readonly reserveRunId?: string | null;
  readonly limitedProviders?: Readonly<Record<string, number | null>>;
  /** Paused only because no approved model had quota; the server resumes it once one does. */
  readonly quotaWait?: boolean;
  readonly gateFailures?: number;
  readonly threadKey: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly objective: string;
  readonly profile: FlywheelProfileId;
  readonly startedAt: number;
  /** The user message that carried the contract; replies before it never count. */
  readonly startMessageId?: string;
  /** Null runs until the lead reports the objective complete. */
  readonly deadlineAt: number | null;
  /** When the run last stopped working (paused or awaiting approval); the clock is frozen from then. */
  readonly pausedAt?: number | null;
  /** Total time spent paused or awaiting approval, so "Ran Xm" counts only working time. */
  readonly pausedMs?: number;
  readonly endedAt?: number | null;
  readonly maxIterations: number;
  readonly iteration: number;
  readonly autonomy?: FlywheelAutonomy;
  /** The mode the lead was last told, so a mid-run switch is sent once with the next iteration. */
  readonly sentAutonomy?: FlywheelAutonomy;
  readonly status: FlywheelRunStatus;
  readonly statusDetail: string | null;
  /** What the lead runs on now; differs from `originalLead` after a reserve switch. */
  readonly lead: ModelSelection;
  readonly originalLead: ModelSelection;
  readonly pendingSwitch: ModelSelection | null;
  /** A balancing switch planned last iteration, so the outgoing lead could write a handoff. */
  readonly handoffTo?: ModelSelection | null;
  /** The iteration the lead last changed model; balancing waits a few iterations after it. */
  readonly leadSwitchIteration?: number;
  /** The models the lead was last given per strength, best first. */
  readonly subagentModels?: TeamModels | null;
  /** The team section the lead last received, to resend it when it changes. */
  readonly teamBrief?: string | null;
  readonly lowEffort: boolean;
  /** The user's mid-run changes to the prompt, sent with the next iteration and then cleared. */
  readonly pendingNote?: string | null;
  /** Set by Resume or an approved switch: send the next iteration without a new reply. */
  readonly resumeRequested?: boolean;
  /** Assistant messages already acted on, so a re-render never sends twice. */
  readonly handledMessageIds: readonly string[];
  readonly checks?: readonly CheckResult[];
  readonly awaitingAcceptance?: boolean;
  readonly missingStatuses?: number;
  readonly failureStreaks?: readonly FailureStreak[];
  readonly events: readonly FlywheelRunEvent[];
  readonly decisions: readonly FlywheelRunDecision[];
  /** Whether the Flywheel bar above the composer shows this session. */
  readonly panelOpen: boolean;
  /** The run's section in the thread details panel is folded to its status row. */
  readonly detailsCollapsed?: boolean;
  /** The checkpoint each finished iteration left, keyed by iteration number, for Revert. */
  readonly iterationCheckpoints?: Readonly<Record<string, string>>;
  readonly pendingRevert?: NonNullable<FlywheelSession["pendingRevert"]> | null;
}

const MAX_EVENTS = 200;
const MAX_HANDLED = 50;
export const BLOCKED_EVENT_TITLE = "Paused: lead is blocked";
/** Status detail of a session whose thread was archived, settled or removed. */
export const UNAVAILABLE_OR_SETTLED_DETAIL = "Thread unavailable or settled.";

export function flywheelThreadKey(environmentId: string, threadId: string) {
  return `${environmentId}:${threadId}`;
}

export function withEvent(
  run: FlywheelRun,
  title: string,
  detail: string | null = null,
): FlywheelRun {
  return {
    ...run,
    events: [
      { at: DateTime.toEpochMillis(DateTime.nowUnsafe()), iteration: run.iteration, title, detail },
      ...run.events,
    ].slice(0, MAX_EVENTS),
  };
}

/**
 * Moves the run to a status and keeps the wall-clock deadline honest: time spent paused or
 * waiting for approval is handed back when the run returns to running.
 */
export function withStatus(
  run: FlywheelRun,
  status: FlywheelRunStatus,
  now = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): FlywheelRun {
  if (status === "paused" || status === "awaitingApproval")
    return { ...run, status, quotaWait: false, pausedAt: run.pausedAt ?? now };
  const pausedFor = run.pausedAt == null ? 0 : Math.max(0, now - run.pausedAt);
  const pausedMs = (run.pausedMs ?? 0) + pausedFor;
  if (status === "ended")
    return {
      ...run,
      quotaWait: false,
      awaitingAcceptance: false,
      status,
      endedAt: now,
      pausedAt: null,
      pausedMs,
    };
  return {
    ...run,
    status,
    quotaWait: false,
    awaitingAcceptance: false,
    pausedAt: null,
    pausedMs,
    deadlineAt: run.deadlineAt === null ? null : run.deadlineAt + pausedFor,
  };
}

/**
 * Switches a session between Build and Consult. A live session tells its lead with the next
 * iteration; a finished Consult session reopens in Build to carry out what it proposed.
 */
export function withAutonomy(
  run: FlywheelRun,
  autonomy: FlywheelAutonomy,
  now = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): FlywheelRun {
  const current = run.autonomy ?? "build";
  if (current === autonomy) return run;
  const switched = {
    ...run,
    ...(autonomy === "consult" ? { pendingNote: withoutCadenceChange(run.pendingNote) } : {}),
    awaitingAcceptance: false,
    statusDetail: run.awaitingAcceptance ? null : run.statusDetail,
    autonomy,
    sentAutonomy: run.sentAutonomy ?? current,
  };
  const title = autonomy === "build" ? "Switched to Build mode" : "Switched to Consult mode";
  if (run.status !== "ended")
    return withEvent(switched, title, "The lead gets the change with the next iteration.");
  // The time it sat finished counts as paused, so the clock picks up where it stopped. A spent
  // time limit or iteration cap would end it again at once, so the build runs until done.
  const reopened = withStatus(
    {
      ...switched,
      pausedAt: run.endedAt ?? now,
      endedAt: null,
      statusDetail: null,
      resumeRequested: true,
      panelOpen: true,
    },
    "running",
    now,
  );
  const spent =
    (reopened.deadlineAt !== null && now >= reopened.deadlineAt) ||
    (reopened.maxIterations > 0 && reopened.iteration >= reopened.maxIterations);
  return withEvent(
    spent ? { ...reopened, deadlineAt: null, maxIterations: 0 } : reopened,
    title,
    spent ? "Carrying out the proposal until the objective is done." : "Carrying out the proposal.",
  );
}

/** Working time so far: wall clock since the start, less any time spent paused. */
export function activeRunMs(run: FlywheelRun, now: number) {
  const until = run.endedAt ?? run.pausedAt ?? now;
  return Math.max(0, until - run.startedAt - (run.pausedMs ?? 0));
}

/**
 * Applies a mid-run prompt edit: a changed objective replaces the shown one, and both changes
 * queue as a note for the lead's next iteration. Returns the run unchanged when nothing changed.
 */
export function withPromptUpdate(
  run: FlywheelRun,
  update: { readonly objective: string; readonly instructions: string },
): FlywheelRun {
  const objective = update.objective.trim();
  const instructions = update.instructions.trim();
  const objectiveChanged = objective !== "" && objective !== run.objective;
  const parts = [
    objectiveChanged ? `The user changed the objective to: ${objective}` : "",
    instructions ? `New instructions from the user: ${instructions}` : "",
  ].filter(Boolean);
  if (parts.length === 0) return run;
  return withEvent(
    {
      ...run,
      ...(objectiveChanged ? { checks: [] } : {}),
      awaitingAcceptance: false,
      statusDetail: run.awaitingAcceptance ? null : run.statusDetail,
      objective: objectiveChanged ? objective : run.objective,
      pendingNote: [run.pendingNote, ...parts].filter(Boolean).join("\n"),
    },
    "You updated the prompt",
    parts.join(" "),
  );
}

export function withHandled(run: FlywheelRun, messageId: string): FlywheelRun {
  return { ...run, handledMessageIds: [messageId, ...run.handledMessageIds].slice(0, MAX_HANDLED) };
}

export function withDecisions(
  run: FlywheelRun,
  decisions: readonly FlywheelDecision[],
): FlywheelRun {
  if (decisions.length === 0) return run;
  const at = DateTime.toEpochMillis(DateTime.nowUnsafe());
  return {
    ...run,
    decisions: [
      ...decisions.map((decision) => ({ ...decision, at, iteration: run.iteration })).reverse(),
      ...run.decisions,
    ].slice(0, MAX_EVENTS),
  };
}

export function acceptanceCriteria(objective: string) {
  const criteria: { id: string; text: string }[] = [];
  let fence = "";
  for (const line of objective.split(/\r?\n/)) {
    if (fence) {
      if (line.trim().startsWith(fence)) fence = "";
      continue;
    }
    fence = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1] ?? "";
    const criterion = /^\s*[-*+]\s+\[ \]\s+(.+)/.exec(line)?.[1]?.trim();
    if (criterion) criteria.push({ id: String(criteria.length), text: criterion });
  }
  return criteria;
}

export function resumeRunForWork(
  run: FlywheelRun,
  now = DateTime.toEpochMillis(DateTime.nowUnsafe()),
) {
  if (run.status !== "paused") return run;
  const resumed = withStatus(
    {
      ...run,
      statusDetail: null,
      resumeRequested: true,
      gateFailures: 0,
      limitedProviders: Object.fromEntries(
        Object.entries(run.limitedProviders ?? {}).filter(
          ([id, reset]) => id !== run.lead.instanceId && reset !== null && reset > now,
        ),
      ),
    },
    "running",
    now,
  );
  const spent =
    (resumed.deadlineAt !== null && now >= resumed.deadlineAt) ||
    (resumed.maxIterations > 0 && resumed.iteration >= resumed.maxIterations);
  if (!spent) return withEvent(resumed, "Resumed");
  return withEvent(
    {
      ...resumed,
      deadlineAt:
        resumed.deadlineAt !== null && resumed.deadlineAt > now ? resumed.deadlineAt : null,
      maxIterations: resumed.iteration + 1,
    },
    "Resumed",
    "One additional iteration after reaching the limit.",
  );
}

export function requestAcceptance(run: FlywheelRun) {
  if (run.autonomy === "consult" || !acceptanceCriteria(run.objective).length) return run;
  const statusDetail = "Review the acceptance criteria or resume to request more work.";
  return withEvent(
    withStatus({ ...run, awaitingAcceptance: true, statusDetail }, "paused"),
    "Awaiting acceptance",
    statusDetail,
  );
}

export function acceptRun(run: FlywheelRun, snapshot: FlywheelRun, approved: ReadonlySet<string>) {
  if (
    run.status !== "paused" ||
    run.autonomy === "consult" ||
    !run.awaitingAcceptance ||
    run.pendingNote ||
    run.startedAt !== snapshot.startedAt ||
    run.iteration !== snapshot.iteration ||
    run.objective !== snapshot.objective ||
    run.autonomy !== snapshot.autonomy
  )
    return run;
  const criteria = acceptanceCriteria(run.objective);
  if (!criteria.length || !criteria.every((item) => approved.has(item.id))) return run;
  return withEvent(
    withStatus({ ...run, statusDetail: "You accepted the listed criteria." }, "ended"),
    "Accepted by you",
    criteria.map((item) => item.text).join("\n"),
  );
}

/** Steering stays on the prompt's run. A later user turn has its own prompt. */
export function withIterationCheckpoint(
  run: FlywheelRun,
  runs: readonly {
    readonly ordinal: number;
    readonly status: string;
    readonly userMessageId: string;
    readonly checkpointId: string | null;
  }[],
): FlywheelRun {
  const prompt =
    run.iteration > 1
      ? `flywheel:${run.threadId}:${run.startedAt}:${run.iteration}`
      : run.startMessageId;
  let last: (typeof runs)[number] | undefined;
  for (const candidate of runs) {
    if (
      candidate.userMessageId !== prompt ||
      candidate.status === "rolled_back" ||
      candidate.checkpointId === null
    )
      continue;
    if (!last || candidate.ordinal > last.ordinal) last = candidate;
  }
  const checkpointId = last?.checkpointId;
  const key = String(run.iteration);
  if (!checkpointId || run.iterationCheckpoints?.[key] === checkpointId) return run;
  return { ...run, iterationCheckpoints: { ...run.iterationCheckpoints, [key]: checkpointId } };
}

export function withPendingRevert(
  run: FlywheelRun,
  pendingRevert: NonNullable<FlywheelRun["pendingRevert"]>,
): FlywheelRun {
  const title = `Reverting to iteration ${pendingRevert.iteration}`;
  return withEvent(
    {
      ...(run.status === "ended" ? run : withStatus(run, "paused")),
      statusDetail: title,
      pendingRevert,
      pendingSwitch: null,
      handoffTo: null,
      awaitingAcceptance: false,
      resumeRequested: false,
    },
    title,
  );
}

export function withRevertResult(run: FlywheelRun, error: string | null): FlywheelRun {
  if (!run.pendingRevert) return run;
  const { iteration } = run.pendingRevert;
  const title =
    error === null
      ? `Reverted to iteration ${iteration}`
      : `Revert to iteration ${iteration} failed: ${error}`;
  const settled = { ...run, pendingRevert: null, statusDetail: title };
  if (error !== null) return withEvent(settled, title);
  const iterationCheckpoints = Object.fromEntries(
    Object.entries(run.iterationCheckpoints ?? {}).filter(([key]) => Number(key) <= iteration),
  );
  return withEvent({ ...settled, iterationCheckpoints }, title);
}
