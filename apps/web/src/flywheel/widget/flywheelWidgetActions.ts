import type { EnvironmentId, FlywheelAction, ThreadId } from "@t3tools/contracts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { useFlywheelStore } from "../flywheelStore";

export interface FlywheelSessionTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly startedAt: number;
}

export function mutateFlywheelSession(session: FlywheelSessionTarget, action: FlywheelAction) {
  return runAtomCommand(appAtomRegistry, serverEnvironment.mutateFlywheel, {
    environmentId: session.environmentId,
    input: { threadId: session.threadId, startedAt: session.startedAt, action },
  });
}

export async function pauseFlywheelSessions(sessions: ReadonlyArray<FlywheelSessionTarget>) {
  await Promise.all(sessions.map((session) => mutateFlywheelSession(session, { type: "pause" })));
}

/** The tray's "Pause all sessions" reaches this window when the floating wheel is not up. */
export function startFlywheelPauseAllRequests(): () => void {
  return (
    window.desktopBridge?.flywheelWidget?.onPauseAll(() => {
      const running = Object.values(useFlywheelStore.getState().runs).filter(
        (run) => run.status === "running",
      );
      void pauseFlywheelSessions(running);
    }) ?? (() => {})
  );
}
