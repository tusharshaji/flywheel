import type { EnvironmentId, ModelSelection, ThreadId } from "@t3tools/contracts";
import type { CheckResult, FailureStreak } from "./flywheelChecks";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  decodeFlywheelConfig,
  sameLead,
  DEFAULT_FLYWHEEL_CONFIG,
  type FlywheelAutonomy,
  type FlywheelConfig,
  type FlywheelDecision,
  type FlywheelProfileId,
  type TeamModels,
} from "./flywheelModel";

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
  readonly config?: FlywheelConfig;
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
}

interface FlywheelState {
  readonly config: FlywheelConfig;
  /** Flywheel shapes the next message sent from any composer. */
  readonly armed: boolean;
  readonly runs: Readonly<Record<string, FlywheelRun>>;
  readonly setConfig: (update: (config: FlywheelConfig) => FlywheelConfig) => void;
  readonly setArmed: (armed: boolean) => void;
  readonly putRun: (run: FlywheelRun) => void;
  readonly updateRun: (threadKey: string, update: (run: FlywheelRun) => FlywheelRun) => void;
  readonly removeRun: (threadKey: string) => void;
}

const STORAGE_KEY = "flywheel:v1";
const MAX_EVENTS = 200;
const MAX_HANDLED = 50;
const MAX_ENDED_RUNS = 20;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const RUN_STATUSES: ReadonlySet<unknown> = new Set([
  "running",
  "paused",
  "awaitingApproval",
  "ended",
]);

/** Stored runs are untrusted: drop any entry the watcher or panel could not render. */
function isStoredRun(value: unknown): value is FlywheelRun {
  return (
    isRecord(value) &&
    typeof value.threadKey === "string" &&
    typeof value.environmentId === "string" &&
    typeof value.threadId === "string" &&
    typeof value.objective === "string" &&
    typeof value.startedAt === "number" &&
    typeof value.iteration === "number" &&
    typeof value.maxIterations === "number" &&
    RUN_STATUSES.has(value.status) &&
    isRecord(value.lead) &&
    isRecord(value.originalLead) &&
    Array.isArray(value.handledMessageIds) &&
    Array.isArray(value.events) &&
    Array.isArray(value.decisions)
  );
}

/** Keeps every live run and only the newest ended ones. */
function pruneRuns(runs: Readonly<Record<string, FlywheelRun>>): Record<string, FlywheelRun> {
  const ended = Object.values(runs)
    .filter((run) => run.status === "ended")
    .toSorted((a, b) => b.startedAt - a.startedAt)
    .slice(MAX_ENDED_RUNS);
  if (ended.length === 0) return { ...runs };
  const drop = new Set(ended.map((run) => run.threadKey));
  return Object.fromEntries(Object.entries(runs).filter(([key]) => !drop.has(key)));
}

export const BLOCKED_EVENT_TITLE = "Paused: lead is blocked";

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
    events: [{ at: Date.now(), iteration: run.iteration, title, detail }, ...run.events].slice(
      0,
      MAX_EVENTS,
    ),
  };
}

/**
 * Moves the run to a status and keeps the wall-clock deadline honest: time spent paused or
 * waiting for approval is handed back when the run returns to running.
 */
export function withStatus(
  run: FlywheelRun,
  status: FlywheelRunStatus,
  now = Date.now(),
): FlywheelRun {
  if (status === "paused" || status === "awaitingApproval")
    return { ...run, status, pausedAt: run.pausedAt ?? now };
  const pausedFor = run.pausedAt == null ? 0 : Math.max(0, now - run.pausedAt);
  const pausedMs = (run.pausedMs ?? 0) + pausedFor;
  if (status === "ended")
    return { ...run, awaitingAcceptance: false, status, endedAt: now, pausedAt: null, pausedMs };
  return {
    ...run,
    status,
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
  now = Date.now(),
): FlywheelRun {
  const current = run.autonomy ?? "build";
  if (current === autonomy) return run;
  const switched = {
    ...run,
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
  const at = Date.now();
  return {
    ...run,
    decisions: [
      ...decisions.map((decision) => ({ ...decision, at, iteration: run.iteration })).reverse(),
      ...run.decisions,
    ].slice(0, MAX_EVENTS),
  };
}

export const useFlywheelStore = create<FlywheelState>()(
  persist(
    (set) => ({
      config: DEFAULT_FLYWHEEL_CONFIG,
      armed: false,
      runs: {},
      setConfig: (update) => set((state) => ({ config: update(state.config) })),
      setArmed: (armed) => set({ armed }),
      putRun: (run) =>
        set((state) => ({ runs: pruneRuns({ ...state.runs, [run.threadKey]: run }) })),
      updateRun: (threadKey, update) =>
        set((state) => {
          const run = state.runs[threadKey];
          return run ? { runs: { ...state.runs, [threadKey]: update(run) } } : {};
        }),
      removeRun: (threadKey) =>
        set((state) => {
          const { [threadKey]: _removed, ...runs } = state.runs;
          return { runs };
        }),
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ config: state.config, armed: state.armed, runs: state.runs }),
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as Partial<FlywheelState>;
        return {
          ...current,
          config: decodeFlywheelConfig(stored.config),
          armed: stored.armed === true,
          runs: isRecord(stored.runs)
            ? pruneRuns(
                Object.fromEntries(
                  Object.entries(stored.runs)
                    .filter(([key, run]) => isStoredRun(run) && run.threadKey === key)
                    .map(([key, run]) => [
                      key,
                      { ...run, config: decodeFlywheelConfig(run.config ?? stored.config) },
                    ]),
                ),
              )
            : {},
        };
      },
    },
  ),
);

// Another tab's writes would otherwise be overwritten by this tab's stale copy on its next set.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) void useFlywheelStore.persist.rehydrate();
  });
}

export function setPausedLead(threadKey: string, lead: ModelSelection) {
  const store = useFlywheelStore.getState();
  const run = store.runs[threadKey];
  if (run?.status !== "paused" || sameLead(run.lead, lead)) return;
  store.updateRun(threadKey, (current) =>
    withEvent(
      {
        ...current,
        lead,
        lowEffort: false,
        handoffTo: null,
        leadSwitchIteration: current.iteration,
      },
      "Lead set from the composer",
      lead.model,
    ),
  );
}

export function useFlywheelRun(threadKey: string | null) {
  return useFlywheelStore((state) => (threadKey === null ? null : (state.runs[threadKey] ?? null)));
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

export function resumeRunForWork(run: FlywheelRun, now = Date.now()) {
  if (run.status !== "paused") return run;
  const resumed = withStatus({ ...run, statusDetail: null, resumeRequested: true }, "running", now);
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
