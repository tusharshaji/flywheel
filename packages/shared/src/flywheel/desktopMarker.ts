import { BLOCKED_EVENT_TITLE, type FlywheelRun, type FlywheelRunStatus } from "./run.ts";

/**
 * `<stateDir>/flywheel.active`: written by a desktop-mode server while any session is live, so
 * Electron can decide on last-window close without opening the server database.
 */
export interface FlywheelDesktopMarkerSession {
  readonly environmentId: string;
  readonly threadId: string;
  readonly status: Exclude<FlywheelRunStatus, "ended">;
  readonly quotaWait: boolean;
  readonly awaitingAcceptance: boolean;
  /** Paused because the lead reported it is blocked and needs the user. */
  readonly blocked: boolean;
  readonly iteration: number;
  readonly maxIterations: number;
  readonly objective: string;
  readonly statusDetail: string | null;
  readonly updatedAt: number;
}

/** A session that ended recently, so the desktop can tell finishing apart from stopping. */
export interface FlywheelDesktopMarkerEnded {
  readonly environmentId: string;
  readonly threadId: string;
  readonly outcome: "finished" | "stopped";
  readonly at: number;
}

export interface FlywheelDesktopMarker {
  readonly version: 1;
  /** Keep the app running: a session is working, or waiting for quota to resume by itself. */
  readonly keepAlive: boolean;
  readonly sessions: readonly FlywheelDesktopMarkerSession[];
  readonly ended: readonly FlywheelDesktopMarkerEnded[];
}

const STATUSES = new Set<string>(["running", "paused", "awaitingApproval"]);

/** The latest state change, not the latest event: notes such as an edited objective come after it. */
export function blockedByLead(run: Pick<FlywheelRun, "status" | "events">) {
  if (run.status !== "paused") return false;
  const transition = run.events.find(
    (event) =>
      event.title === BLOCKED_EVENT_TITLE ||
      event.title === "Resumed" ||
      event.title.startsWith("Revert") ||
      event.title.startsWith("Paused") ||
      event.title.startsWith("Iteration "),
  );
  return transition?.title === BLOCKED_EVENT_TITLE;
}

/** Null for an ended session, which never keeps the marker. */
export function flywheelDesktopMarkerSession(
  run: FlywheelRun,
): FlywheelDesktopMarkerSession | null {
  if (run.status === "ended") return null;
  return {
    environmentId: run.environmentId,
    threadId: run.threadId,
    status: run.status,
    quotaWait: run.status === "paused" && run.quotaWait === true,
    awaitingAcceptance: run.awaitingAcceptance === true,
    blocked: blockedByLead(run),
    iteration: run.iteration,
    maxIterations: run.maxIterations,
    objective: run.objective.slice(0, 120),
    statusDetail: run.statusDetail,
    updatedAt: run.events[0]?.at ?? run.startedAt,
  };
}

/** Null when no session is live or recently ended, meaning the marker file should not exist. */
export function flywheelDesktopMarker(
  sessions: readonly FlywheelDesktopMarkerSession[],
  ended: readonly FlywheelDesktopMarkerEnded[] = [],
): FlywheelDesktopMarker | null {
  if (sessions.length === 0 && ended.length === 0) return null;
  return {
    version: 1,
    keepAlive: sessions.some((session) => session.status === "running" || session.quotaWait),
    sessions,
    ended,
  };
}

export function encodeFlywheelDesktopMarker(marker: FlywheelDesktopMarker) {
  return JSON.stringify(marker);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseSession(value: unknown): FlywheelDesktopMarkerSession | null {
  if (!isRecord(value)) return null;
  const { environmentId, threadId, status, iteration, maxIterations, objective, updatedAt } = value;
  if (
    typeof environmentId !== "string" ||
    typeof threadId !== "string" ||
    typeof status !== "string" ||
    !STATUSES.has(status)
  )
    return null;
  const count = (input: unknown) =>
    typeof input === "number" && Number.isFinite(input) ? input : 0;
  return {
    environmentId,
    threadId,
    status: status as FlywheelDesktopMarkerSession["status"],
    quotaWait: value.quotaWait === true,
    awaitingAcceptance: value.awaitingAcceptance === true,
    blocked: value.blocked === true,
    iteration: count(iteration),
    maxIterations: count(maxIterations),
    objective: typeof objective === "string" ? objective : "",
    statusDetail: typeof value.statusDetail === "string" ? value.statusDetail : null,
    updatedAt: count(updatedAt),
  };
}

function parseEnded(value: unknown): FlywheelDesktopMarkerEnded | null {
  if (!isRecord(value)) return null;
  const { environmentId, threadId, outcome, at } = value;
  if (
    typeof environmentId !== "string" ||
    typeof threadId !== "string" ||
    (outcome !== "finished" && outcome !== "stopped") ||
    typeof at !== "number" ||
    !Number.isFinite(at)
  )
    return null;
  return { environmentId, threadId, outcome, at };
}

/**
 * Reads the marker leniently. Servers before v1.0 wrote the bare text "running", which only ever
 * meant keep alive. Returns null when the content is unreadable.
 */
export function parseFlywheelDesktopMarker(text: string): FlywheelDesktopMarker | null {
  const trimmed = text.trim();
  if (trimmed === "running") return { version: 1, keepAlive: true, sessions: [], ended: [] };
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.keepAlive !== "boolean") return null;
  const sessions = Array.isArray(value.sessions)
    ? value.sessions
        .map(parseSession)
        .filter((session): session is FlywheelDesktopMarkerSession => session !== null)
    : [];
  const ended = Array.isArray(value.ended)
    ? value.ended
        .map(parseEnded)
        .filter((entry): entry is FlywheelDesktopMarkerEnded => entry !== null)
    : [];
  return { version: 1, keepAlive: value.keepAlive, sessions, ended };
}
