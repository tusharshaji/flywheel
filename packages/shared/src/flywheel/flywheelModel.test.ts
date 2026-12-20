import { EnvironmentId, ThreadId, type ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { applyAction } from "./actions.ts";
import {
  encodeFlywheelDesktopMarker,
  flywheelDesktopMarker,
  flywheelDesktopMarkerSession,
  parseFlywheelDesktopMarker,
} from "./desktopMarker.ts";
import {
  applyFlywheelPreset,
  buildContinuationPrompt,
  buildFlywheelContract,
  BUILT_IN_FLYWHEEL_PRESETS,
  decodeFlywheelConfig,
  DEFAULT_FLYWHEEL_CONFIG,
  presetFromConfig,
  type FlywheelConfig,
} from "./flywheelModel.ts";
import { BLOCKED_EVENT_TITLE, withIterationCheckpoint, type FlywheelRun } from "./run.ts";

const lead = { instanceId: "codex" as ProviderInstanceId, model: "gpt-6.3-astra" };
const run: FlywheelRun = {
  threadKey: "env:thread",
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("thread"),
  objective: "Ship it",
  profile: "auto",
  startedAt: 1,
  startMessageId: "start",
  deadlineAt: null,
  maxIterations: 0,
  iteration: 2,
  status: "running",
  statusDetail: null,
  lead,
  originalLead: lead,
  pendingSwitch: null,
  lowEffort: false,
  handledMessageIds: [],
  events: [],
  decisions: [],
  panelOpen: true,
  config: DEFAULT_FLYWHEEL_CONFIG,
};
const contractFor = (overrides: Partial<FlywheelConfig>) =>
  buildFlywheelContract({
    config: { ...DEFAULT_FLYWHEEL_CONFIG, ...overrides },
    profile: "auto",
    tasks: [],
    roles: [],
    leadLabel: "Codex · gpt-6.3-astra",
  });

describe("commit cadence", () => {
  it("decodes unknown levels as manual and states the cadence only in Build", () => {
    expect(decodeFlywheelConfig({}).ciLevel).toBe("manual");
    expect(decodeFlywheelConfig({ ciLevel: "hourly" }).ciLevel).toBe("manual");
    expect(decodeFlywheelConfig({ ciLevel: "milestones" }).ciLevel).toBe("milestones");
    expect(contractFor({})).not.toContain("Commits:");
    expect(contractFor({ ciLevel: "milestones", autonomy: "consult" })).not.toContain("Commits:");
    expect(contractFor({ ciLevel: "endOfRun" })).toContain(
      "Commits: make one clean commit at the end of the session, only after verification passes",
    );
    expect(contractFor({ ciLevel: "everyIteration" })).toContain(
      "Never push unless the user asked you to.",
    );
    const branches = contractFor({ ciLevel: "milestones", branchPerSubagent: true });
    expect(branches).toContain("Merge each reviewed PR once it is ready.");
    expect(branches).toContain("Push only through the branch and pull request workflow.");
    const prompt = (ciLevel: FlywheelConfig["ciLevel"], consult = false) =>
      buildContinuationPrompt({
        iteration: 3,
        remainingMinutes: null,
        note: null,
        consult,
        ...(ciLevel ? { ciLevel } : {}),
      });
    expect(prompt("everyIteration")).toContain("Commit cadence:");
    expect(prompt("manual")).not.toContain("Commit cadence:");
    expect(prompt("everyIteration", true)).not.toContain("Commit cadence:");
  });

  it("tells the lead once about the latest cadence change mid-run", () => {
    const configure = (current: FlywheelRun, ciLevel: FlywheelConfig["ciLevel"]) =>
      applyAction(current, {
        type: "configure",
        config: { ...DEFAULT_FLYWHEEL_CONFIG, ...(ciLevel ? { ciLevel } : {}) },
      });
    const noted = configure(
      { ...run, pendingNote: "New instructions from the user: hi" },
      "endOfRun",
    );
    const changed = configure(noted, "everyIteration");
    expect(changed.pendingNote?.split("\n")).toEqual([
      "New instructions from the user: hi",
      expect.stringContaining("commit at the end of every iteration"),
    ]);
    expect(configure(changed, "everyIteration").pendingNote).toBe(changed.pendingNote);
    expect(configure({ ...run, autonomy: "consult" }, "milestones").pendingNote).toBeUndefined();
    const consult = applyAction(changed, { type: "mode", mode: "consult" });
    expect(consult.pendingNote).toBe("New instructions from the user: hi");
    expect(
      applyAction(configure(run, "milestones"), { type: "mode", mode: "consult" }).pendingNote,
    ).toBeNull();
    const restored = buildContinuationPrompt({
      iteration: 3,
      remainingMinutes: null,
      note: changed.pendingNote ?? null,
      consult: true,
      ciLevel: "everyIteration",
    });
    expect(restored).toContain("New instructions from the user: hi");
    expect(restored).not.toContain("commit cadence");
  });
});

describe("presets", () => {
  it("applies a preset's settings and saves the current settings as a custom one", () => {
    const overnight = BUILT_IN_FLYWHEEL_PRESETS.find((preset) => preset.id === "overnight")!;
    const applied = applyFlywheelPreset(
      { ...DEFAULT_FLYWHEEL_CONFIG, balanceUsage: false },
      overnight,
    );
    expect(applied).toMatchObject({
      duration: { kind: "minutes", minutes: 240 },
      maxIterations: 0,
      autonomy: "build",
      ciLevel: "milestones",
      balanceUsage: true,
    });
    const audit = BUILT_IN_FLYWHEEL_PRESETS.find((preset) => preset.id === "audit")!;
    expect(applyFlywheelPreset(applied, audit).balanceUsage).toBe(true);
    const saved = presetFromConfig("  My Nightly ", applyFlywheelPreset(applied, audit));
    expect(saved).toEqual({
      id: "custom:my-nightly",
      name: "My Nightly",
      builtIn: false,
      settings: { ...audit.settings, balanceUsage: true },
    });
    expect(applyFlywheelPreset(DEFAULT_FLYWHEEL_CONFIG, saved)).toMatchObject(audit.settings);
  });
});

describe("iteration checkpoints", () => {
  it("records only the iteration's own surviving checkpoint when a user interrupts", () => {
    const runs = [
      { ordinal: 1, userMessageId: "start", checkpointId: "cp-1", status: "completed" },
      {
        ordinal: 2,
        userMessageId: "flywheel:thread:1:2",
        checkpointId: "cp-2",
        status: "completed",
      },
      {
        ordinal: 3,
        userMessageId: "flywheel:thread:1:2",
        checkpointId: "cp-3",
        status: "rolled_back",
      },
      { ordinal: 4, userMessageId: "user", checkpointId: "cp-4", status: "completed" },
    ];
    const recorded = withIterationCheckpoint(run, runs);
    expect(recorded.iterationCheckpoints).toEqual({ "2": "cp-2" });
    expect(withIterationCheckpoint({ ...run, iteration: 1 }, runs).iterationCheckpoints).toEqual({
      "1": "cp-1",
    });
    expect(withIterationCheckpoint(recorded, runs)).toBe(recorded);
    expect(withIterationCheckpoint(run, runs.slice(2))).toBe(run);
  });
});

describe("desktop marker", () => {
  it("keeps the app alive only for working or quota-waiting sessions and reads old markers", () => {
    const blocked = flywheelDesktopMarkerSession({
      ...run,
      status: "paused",
      events: [{ at: 5, iteration: 2, title: BLOCKED_EVENT_TITLE, detail: null }],
    })!;
    expect(blocked).toMatchObject({ blocked: true, updatedAt: 5 });
    expect(flywheelDesktopMarkerSession({ ...run, status: "ended" })).toBeNull();
    expect(flywheelDesktopMarker([])).toBeNull();
    const marker = flywheelDesktopMarker([blocked])!;
    expect(marker.keepAlive).toBe(false);
    expect(parseFlywheelDesktopMarker(encodeFlywheelDesktopMarker(marker))).toEqual(marker);
    const waiting = flywheelDesktopMarkerSession({ ...run, status: "paused", quotaWait: true })!;
    expect(flywheelDesktopMarker([blocked, waiting])?.keepAlive).toBe(true);
    const ended = [
      { environmentId: "env", threadId: "one", outcome: "finished", at: 10 },
      { environmentId: "env", threadId: "two", outcome: "stopped", at: 12 },
    ] as const;
    const recent = flywheelDesktopMarker([], ended)!;
    expect(recent.keepAlive).toBe(false);
    expect(parseFlywheelDesktopMarker(encodeFlywheelDesktopMarker(recent))?.ended).toEqual(ended);
    expect(
      parseFlywheelDesktopMarker(
        JSON.stringify({ ...recent, ended: [...ended, { ...ended[0], outcome: "unknown" }] }),
      )?.ended,
    ).toEqual(ended);
    expect(
      parseFlywheelDesktopMarker('{"version":1,"keepAlive":false,"sessions":[]}')?.ended,
    ).toEqual([]);
    expect(parseFlywheelDesktopMarker("running")).toEqual({
      version: 1,
      keepAlive: true,
      sessions: [],
      ended: [],
    });
    expect(parseFlywheelDesktopMarker("{")).toBeNull();
  });
});
