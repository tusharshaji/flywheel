import { assert, describe, it } from "@effect/vitest";

import {
  diffFlywheelNotifications,
  EMPTY_FLYWHEEL_MARKER,
  parseFlywheelDesktopMarker,
  type FlywheelMarkerSession,
} from "./FlywheelMarker.ts";

const session = (patch: Partial<FlywheelMarkerSession> = {}): FlywheelMarkerSession => ({
  environmentId: "env",
  threadId: "thread",
  status: "running",
  quotaWait: false,
  awaitingAcceptance: false,
  blocked: false,
  iteration: 1,
  maxIterations: 0,
  objective: "Ship it",
  statusDetail: null,
  updatedAt: 1,
  ...patch,
});

describe("parseFlywheelDesktopMarker", () => {
  it("reads sessions and drops entries it cannot use", () => {
    const marker = parseFlywheelDesktopMarker(
      JSON.stringify({
        version: 1,
        keepAlive: true,
        sessions: [
          { environmentId: "env", threadId: "thread", status: "paused", quotaWait: true },
          { environmentId: "env", threadId: "other", status: "ended" },
          { threadId: "missing-environment", status: "running" },
        ],
      }),
    );
    assert.deepEqual(marker, {
      version: 1,
      keepAlive: true,
      ended: [],
      sessions: [
        session({ status: "paused", quotaWait: true, iteration: 0, objective: "", updatedAt: 0 }),
      ],
    });
  });

  it("treats the legacy content as keep-alive without sessions", () => {
    assert.deepEqual(parseFlywheelDesktopMarker("running\n"), {
      version: 1,
      keepAlive: true,
      sessions: [],
      ended: [],
    });
  });

  it("returns null for a torn or empty write", () => {
    assert.isNull(parseFlywheelDesktopMarker(""));
    assert.isNull(parseFlywheelDesktopMarker('{"version":1,"sess'));
    assert.isNull(parseFlywheelDesktopMarker("[]"));
  });
});

describe("diffFlywheelNotifications", () => {
  const live = (...sessions: FlywheelMarkerSession[]) => ({ ...EMPTY_FLYWHEEL_MARKER, sessions });
  it("notifies each transition once, on its rising edge", () => {
    const blocked = session({ status: "paused", blocked: true });
    assert.deepEqual(
      diffFlywheelNotifications(live(session()), live(blocked)).map(({ kind }) => kind),
      ["needsYou"],
    );
    assert.deepEqual(diffFlywheelNotifications(live(blocked), live(blocked)), []);
    assert.deepEqual(
      diffFlywheelNotifications(
        live(session()),
        live(
          session({ status: "awaitingApproval" }),
          session({ threadId: "b", awaitingAcceptance: true }),
        ),
      ).map(({ kind }) => kind),
      ["approveLead", "acceptanceReady"],
    );
  });

  it("reports only explicit finishes, once per environment, thread and end time", () => {
    const finished = {
      environmentId: "env",
      threadId: "thread",
      outcome: "finished",
      at: 2,
    } as const;
    const stopped = { ...finished, outcome: "stopped", threadId: "b" } as const;
    const previous = live(session(), session({ threadId: "b" }));
    const next = { ...live(), ended: [finished, stopped, finished] };
    assert.deepEqual(diffFlywheelNotifications(previous, live()), []);
    assert.deepEqual(diffFlywheelNotifications(previous, next), [
      { kind: "finished", session: session() },
    ]);
    const later = { ...finished, at: 3 };
    const elsewhere = { ...finished, environmentId: "elsewhere" };
    assert.deepEqual(
      diffFlywheelNotifications(next, { ...live(), ended: [finished, later, elsewhere] }),
      [
        { kind: "finished", session: later },
        { kind: "finished", session: elsewhere },
      ],
    );
  });
});
