// The server's `<stateDir>/flywheel.active` file includes live and recently ended sessions.
import type {
  FlywheelDesktopMarker,
  FlywheelDesktopMarkerSession,
} from "@t3tools/shared/flywheel/desktopMarker";

export { parseFlywheelDesktopMarker } from "@t3tools/shared/flywheel/desktopMarker";

export const FLYWHEEL_MARKER_FILE = "flywheel.active";

export type FlywheelMarkerSession = FlywheelDesktopMarkerSession;
export type FlywheelMarker = Pick<FlywheelDesktopMarker, "keepAlive" | "sessions" | "ended">;

export const EMPTY_FLYWHEEL_MARKER: FlywheelMarker = { keepAlive: false, sessions: [], ended: [] };

const flywheelSessionKey = (session: {
  readonly environmentId: string;
  readonly threadId: string;
}) => JSON.stringify([session.environmentId, session.threadId]);

const endedKey = (entry: FlywheelMarker["ended"][number]) =>
  JSON.stringify([entry.environmentId, entry.threadId, entry.at]);

export type FlywheelNotificationKind = "finished" | "needsYou" | "approveLead" | "acceptanceReady";

export interface FlywheelNotification {
  readonly kind: FlywheelNotificationKind;
  readonly session: Pick<FlywheelMarkerSession, "environmentId" | "threadId"> &
    Partial<Pick<FlywheelMarkerSession, "objective" | "statusDetail">>;
}

/**
 * Transitions worth a native notification. Each fires on its rising edge only, so a session
 * notifies once per transition and again only after the state clears and returns.
 */
export function diffFlywheelNotifications(
  previous: FlywheelMarker,
  next: FlywheelMarker,
): ReadonlyArray<FlywheelNotification> {
  const before = new Map(
    previous.sessions.map((session) => [flywheelSessionKey(session), session]),
  );
  const notifications: FlywheelNotification[] = [];
  for (const session of next.sessions) {
    const prior = before.get(flywheelSessionKey(session));
    if (session.status === "awaitingApproval" && prior?.status !== "awaitingApproval") {
      notifications.push({ kind: "approveLead", session });
    }
    if (session.blocked && prior?.blocked !== true)
      notifications.push({ kind: "needsYou", session });
    if (session.awaitingAcceptance && prior?.awaitingAcceptance !== true) {
      notifications.push({ kind: "acceptanceReady", session });
    }
  }
  const seen = new Set(previous.ended.map(endedKey));
  for (const entry of next.ended) {
    const key = endedKey(entry);
    if (entry.outcome !== "finished" || seen.has(key)) continue;
    seen.add(key);
    notifications.push({
      kind: "finished",
      session: before.get(flywheelSessionKey(entry)) ?? entry,
    });
  }
  return notifications;
}
