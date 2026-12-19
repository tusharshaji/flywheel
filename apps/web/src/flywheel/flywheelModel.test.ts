import { detectWorkspace } from "./detectWorkspace";
import { applyAction } from "@t3tools/shared/flywheel/actions";
import { sampleBalance, sampleUsage } from "@t3tools/shared/flywheel/summary";
import { advanceFlywheel, quotaRecovered, rollbackIteration } from "./flywheelEngine";
import { providerHeld, reserveHolds } from "./flywheelQuota";
import {
  blocksCompletion,
  collectChecks,
  continuationReason,
  failureStreaks,
} from "./flywheelChecks";
import {
  EnvironmentId,
  ThreadId,
  type ModelSelection,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  flywheelTurnModes,
  buildBriefSections,
  buildContinuationPrompt,
  buildFlywheelContract,
  collectRunDecisions,
  decideReserveRoute,
  decodeFlywheelConfig,
  DEFAULT_FLYWHEEL_CONFIG,
  defaultTasks,
  iterationMessages,
  modelTier,
  parseDecisions,
  pickSimilarModel,
  parseLeadStatus,
  pickBalanced,
  resolveRoleTargets,
  stripLeadStatusLine,
  suggestProfile,
  type FlywheelConfig,
  type QuotaReading,
} from "./flywheelModel";
import {
  acceptRun,
  resumeRunForWork,
  acceptanceCriteria,
  requestAcceptance,
  activeRunMs,
  withAutonomy,
  withPromptUpdate,
  withStatus,
  type FlywheelRun,
} from "@t3tools/shared/flywheel/run";

const selection = (instanceId: string, model: string) =>
  ({ instanceId: instanceId as ProviderInstanceId, model }) as ModelSelection;
const codex = selection("codex", "gpt-6.3-astra");
const claude = selection("claudeAgent", "claude-opus-5-5");

it.each([
  ["claude-haiku-4-5", 0],
  ["claude_sonnet_5_5", 1],
  ["Claude Opus 5.5", 2],
  ["gpt-5-codex-mini", 0],
  ["gpt_6_luna", 0],
  ["gpt-5.3-codex-spark", 0],
  ["gpt-6.2-sol", 1],
  ["GPT_6_3_ASTRA", 2],
  ["gemini-4-carbon", 0],
  ["antigravity:gemini_4_hydrogen", 0],
  ["Gemini 4 Neon", 2],
  ["gemini_3_flash_lite", 0],
  ["gemini-3-pro", 2],
] as const)("classifies %s", (name, tier) => expect(modelTier(name)).toBe(tier));

describe("flywheel profiles and briefs", () => {
  it.each([
    ["Fix the crash when the login form submits", "debugging"],
    ["Write a cover letter for a design role", "writing"],
    ["Redesign the mobile checkout layout", "frontend"],
    ["add a dark mode toggle to the settings page", "frontend"],
    ["Speed up the slow SQL query behind /api/orders", "backend"],
    ["Build a web app for tracking habits", "fullStack"],
    ["implement subtract in calc.py and have the Reviewer review it", "fullStack"],
    ["Add a review step to the checkout page", "frontend"],
    ["Review the changes in auth.ts and fix what you find", "review"],
    ["Audit the backend API for missing validation", "review"],
    ["hello", "auto"],
  ])("suggests a profile for %s", (idea, profile) => {
    expect(suggestProfile(idea)).toBe(profile);
  });

  it("frames the brief with a persona that fits the idea, not a generic engineer", () => {
    const writing = buildBriefSections({
      idea: "Draft an email to my landlord about the broken heater",
      profile: "writing",
      tasks: ["Draft"],
      autonomy: "build",
    });
    expect(writing.role).toContain("professional correspondence");
    expect(writing.role).not.toContain("engineer");

    const checkout = buildBriefSections({
      idea: "Improve the checkout payment form",
      profile: "frontend",
      tasks: ["Accessibility", "Error states"],
      autonomy: "consult",
    });
    expect(checkout.role).toContain("checkout");
    expect(checkout.focus).toBe("Focus on accessibility, error states.");
    expect(checkout.constraints).toContain("Do not edit files");
  });
});

describe("flywheel session contract", () => {
  it("names each enabled role's exact delegate target and leaves disabled roles out", () => {
    const config = {
      ...DEFAULT_FLYWHEEL_CONFIG,
      roles: DEFAULT_FLYWHEEL_CONFIG.roles.map((role) =>
        role.id === "reviewer"
          ? { ...role, model: claude }
          : role.id === "backend"
            ? { ...role, enabled: false }
            : role,
      ),
    };
    const roles = resolveRoleTargets({
      config,
      lead: codex,
      describe: (s) => ({ modelLabel: s.model, providerLabel: String(s.instanceId) }),
    });
    const contract = buildFlywheelContract({
      config,
      profile: "frontend",
      tasks: ["Accessibility"],
      roles,
      leadLabel: "Codex · gpt-6.3-astra",
    });
    expect(contract).toContain(
      'Reviewer (Independent review of changes and risks.): target: {providerInstanceId: "claudeAgent", model: "claude-opus-5-5"}',
    );
    expect(contract).toContain("as its `target` parameter");
    expect(contract).toContain("Always pass `target`");
    expect(contract).toContain("Work in iterations: plan, implement, test");
    expect(contract).not.toContain("READ-ONLY");
    expect(contract).toContain("UI specialist");
    expect(contract).not.toContain("Backend specialist");
    expect(contract).not.toContain("same as lead");
    expect(contract).toContain("Start each delegate_task title with the role name and a colon");
    expect(contract).toContain("get an independent review");
    expect(contract).toContain("FLYWHEEL: continue");
  });

  it("omits default auto focus areas and review instructions when subagents are disabled", () => {
    const config = {
      ...DEFAULT_FLYWHEEL_CONFIG,
      subagents: { mode: "none" } as const,
      maxIterations: 1,
    };
    const contract = buildFlywheelContract({
      config,
      profile: "auto",
      tasks: defaultTasks("auto"),
      roles: [],
      leadLabel: "Codex · gpt-6.3-astra",
    });
    expect(contract).not.toContain("Focus areas:");
    expect(contract).not.toContain("Team (");
    expect(contract).not.toContain("independent review");
    expect(contract).toContain("Stop after at most 1 iteration.");
  });

  it("asks for a branch and PR per subagent only when that is on and edits are allowed", () => {
    const contractFor = (overrides: Partial<FlywheelConfig>) =>
      buildFlywheelContract({
        config: { ...DEFAULT_FLYWHEEL_CONFIG, ...overrides },
        profile: "auto",
        tasks: [],
        roles: [],
        leadLabel: "Codex · gpt-6.3-astra",
      });
    expect(contractFor({})).not.toContain('isolation: "worktree"');
    expect(contractFor({ branchPerSubagent: true })).toContain('isolation: "worktree"');
    expect(contractFor({ branchPerSubagent: true, autonomy: "consult" })).not.toContain(
      'isolation: "worktree"',
    );
    expect(contractFor({ branchPerSubagent: true, subagents: { mode: "none" } })).not.toContain(
      'isolation: "worktree"',
    );
    expect(decodeFlywheelConfig({ branchPerSubagent: true }).branchPerSubagent).toBe(true);
    expect(decodeFlywheelConfig({}).branchPerSubagent).toBe(false);
  });

  it("keeps Consult read-only throughout, with no implement step", () => {
    const config = { ...DEFAULT_FLYWHEEL_CONFIG, autonomy: "consult" as const };
    const contract = buildFlywheelContract({
      config,
      profile: "auto",
      tasks: [],
      roles: resolveRoleTargets({
        config,
        lead: codex,
        describe: (s) => ({ modelLabel: s.model, providerLabel: String(s.instanceId) }),
      }),
      leadLabel: "Codex · gpt-6.3-astra",
    });
    expect(contract).toContain("Mode: Consult (READ-ONLY). Do NOT create, edit, move or delete");
    expect(contract).toContain("tell every subagent not to create, edit or delete files");
    expect(contract).toContain("propose changes as diffs or exact steps");
    expect(contract).not.toMatch(/plan, implement, test/);
    expect(contract).toContain('"Decision: <what>. Why: <reason>"');
    expect(contract).toContain('"FLYWHEEL: blocked: <reason>"');
    expect(
      buildContinuationPrompt({ iteration: 2, remainingMinutes: 3, note: null, consult: true }),
    ).toContain("read-only");
  });
});

describe("parsing the lead's replies", () => {
  it("reads the status line near the end of a reply", () => {
    expect(parseLeadStatus("Done.\n\n**FLYWHEEL: complete**")).toEqual({
      status: "complete",
      detail: null,
    });
    expect(parseLeadStatus("Need a token.\nFLYWHEEL: blocked: missing API key")).toEqual({
      status: "blocked",
      detail: "missing API key",
    });
    expect(parseLeadStatus("**FLYWHEEL:** continue")).toEqual({ status: "continue", detail: null });
    expect(parseLeadStatus("FLYWHEEL: blocked: `API_KEY` is missing")).toEqual({
      status: "blocked",
      detail: "`API_KEY` is missing",
    });
    expect(parseLeadStatus("No marker here.")).toBeNull();
  });

  it.each([
    ["Done.\n\n**FLYWHEEL: complete**", "Done."],
    ["Need a token.\nFLYWHEEL: blocked: missing API key\n", "Need a token."],
    ["FLYWHEEL: complete\nExtra line after.", "FLYWHEEL: complete\nExtra line after."],
    ["Just normal text.", "Just normal text."],
    ["FLYWHEEL: continue", ""],
  ])("strips only a trailing status line for %j", (input, expected) => {
    expect(stripLeadStatusLine(input)).toBe(expected);
  });

  it("extracts decision lines and their reasons", () => {
    const text = [
      "- **Decision:** Use the existing Button — Why: it already handles focus rings",
      "> Decision: Defer the migration | Why: needs a backup first",
      "Decision: Keep the API",
      "Decision: Split the store. Why: two writers raced",
      "Decision: Wrap `stripLeadStatusLine` in `TimelineAssistantRows`. Why: keeps `FLYWHEEL:` hidden",
    ].join("\n");
    expect(parseDecisions(text)).toEqual([
      { what: "Use the existing Button", why: "it already handles focus rings" },
      { what: "Defer the migration", why: "needs a backup first" },
      { what: "Keep the API", why: null },
      { what: "Split the store", why: "two writers raced" },
      {
        what: "Wrap stripLeadStatusLine in TimelineAssistantRows",
        why: "keeps FLYWHEEL: hidden",
      },
    ]);
  });
});

describe("reserve routing", () => {
  it("keeps a hold until the window rolls forward above reserve or ten points recover", () => {
    const quota = (session: number | null, sessionResetsAt: number | null) => () => ({
      session,
      sessionResetsAt,
      weekly: null,
      unknown: session === null,
    });
    const held = reserveHolds([], [codex], 10, quota(10, 1000));
    expect(held).toEqual([{ ...codex, resetsAt: 1000 }]);
    expect(reserveHolds(held, [], 10, quota(null, null))).toEqual(held);
    expect(reserveHolds(held, [], 10, quota(12, 1000))).toEqual(held);
    expect(reserveHolds(held, [], 10, quota(10, 2000))).toEqual(held);
    expect(reserveHolds(held, [], 10, quota(12, 2000))).toEqual([]);
    expect(reserveHolds(held, [], 10, quota(20, 1000))).toEqual([]);
    expect(reserveHolds([codex], [], 10, quota(20, null))).toEqual([]);
    expect(reserveHolds([codex], [], 90, quota(99, null))).toEqual([codex]);
    expect(reserveHolds([codex], [], 90, quota(100, null))).toEqual([]);
  });

  it("does not share holds across accounts on the same driver", () => {
    const other = selection("other", codex.model);
    const providers = [codex, other].map(({ instanceId }) => ({
      instanceId,
      driver: "codex",
    })) as ServerProvider[];
    expect(providerHeld([codex], other.instanceId, providers)).toBe(false);
  });

  const readings = new Map<string, QuotaReading>();
  const read = (s: ModelSelection) =>
    readings.get(String(s.instanceId)) ?? { session: null, weekly: null, unknown: true };
  const base = {
    current: codex,
    candidates: [claude],
    reserves: DEFAULT_FLYWHEEL_CONFIG.reserves,
    read,
    label: (s: ModelSelection) => s.model,
  };

  it("keeps the lead above its reserves and conserves near them", () => {
    readings.set("codex", { session: 60, weekly: 80, unknown: false });
    expect(decideReserveRoute(base)).toEqual({ kind: "keep", lowEffort: false });
    readings.set("codex", { session: 14, weekly: 80, unknown: false });
    expect(decideReserveRoute(base)).toEqual({ kind: "keep", lowEffort: true });
  });

  it("switches to a model with separate room when the five-hour window hits its reserve", () => {
    readings.set("codex", { session: 10, weekly: 82, unknown: false });
    readings.set("claudeAgent", { session: 100, weekly: 89, unknown: false });
    const decision = decideReserveRoute(base);
    expect(decision.kind).toBe("switch");
    expect(decision.kind === "switch" && decision.to).toEqual(claude);
  });

  it("pauses when no approved model has room, or when asked to", () => {
    readings.set("codex", { session: 82, weekly: 10, unknown: false });
    readings.set("claudeAgent", { session: 5, weekly: 50, unknown: false });
    expect(decideReserveRoute(base).kind).toBe("pause");
    readings.set("claudeAgent", { session: 90, weekly: 90, unknown: false });
    expect(
      decideReserveRoute({ ...base, reserves: { ...base.reserves, onReserve: "pause" } }).kind,
    ).toBe("pause");
  });

  it.each([
    ["gemini_4_flash_lite", "claude", "Claude Haiku 5.5"],
    ["gemini-4-neon", "claude", "Claude Opus 5.5"],
    ["o3-mini", "claude", "Claude Haiku 5.5"],
    ["GPT-6-Luna", "claude", "Claude Haiku 5.5"],
    ["Claude Sonnet 5.5", "codex", "GPT-6.1-Sol"],
    ["Claude Opus 5.5", "codex", "GPT-6 Pro"],
  ])("moves a %s lead to the closest tier on %s: %s", (lead, provider, expected) => {
    const models = {
      claude: [
        { slug: "opus", name: "Claude Opus 5.5", isDefault: true },
        { slug: "sonnet", name: "Claude Sonnet 5.5" },
        { slug: "haiku", name: "Claude Haiku 5.5" },
      ],
      codex: [
        { slug: "sol", name: "GPT-6.1-Sol", isDefault: true },
        { slug: "pro", name: "GPT-6 Pro" },
        { slug: "luna", name: "GPT-6-Luna" },
      ],
    }[provider]!;
    expect(pickSimilarModel(models, modelTier(lead))?.name).toBe(expected);
  });
});

describe("stored config", () => {
  it("keeps built-in roles, restores custom ones and drops malformed values", () => {
    const config = decodeFlywheelConfig({
      profile: "nonsense",
      providerRouting: { codex: "new-mode", claudeAgent: "prefer" },
      duration: { kind: "untilFinished" },
      subagents: { mode: "limit", max: 99, concurrent: 0 },
      roles: [
        { id: "ui", enabled: false },
        { id: "custom-1", name: "Security reviewer", mission: "Threats", enabled: true },
        { id: "custom-2", name: "" },
      ],
    });
    expect(config.profile).toBe("auto");
    expect(config.providerRouting).toEqual({ claudeAgent: "prefer" });
    expect(config.duration).toEqual({ kind: "untilFinished" });
    expect(config.subagents).toEqual({ mode: "limit", max: 12, concurrent: 1 });
    expect(config.roles.find((role) => role.id === "ui")?.enabled).toBe(false);
    expect(config.roles.map((role) => role.name)).toContain("Security reviewer");
    expect(config.roles).toHaveLength(5);

    const clamped = decodeFlywheelConfig({ subagents: { mode: "limit", max: 2, concurrent: 6 } });
    expect(clamped.subagents).toEqual({ mode: "limit", max: 2, concurrent: 2 });
  });
});

const baseRun: FlywheelRun = {
  threadKey: "env:thread",
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("thread"),
  objective: "Add a test",
  profile: "auto",
  startedAt: 0,
  deadlineAt: null,
  maxIterations: 3,
  iteration: 1,
  status: "running",
  statusDetail: null,
  lead: codex,
  originalLead: codex,
  pendingSwitch: null,
  lowEffort: false,
  handledMessageIds: [],
  events: [],
  decisions: [],
  panelOpen: true,
};

describe("run clock", () => {
  it("leaves paused time out of the time a run worked", () => {
    const minute = 60_000;
    const started = baseRun;
    const paused = withStatus(started, "paused", 1 * minute);
    expect(activeRunMs(paused, 9 * minute)).toBe(1 * minute);
    const resumed = withStatus(paused, "running", 8 * minute);
    const ended = withStatus(resumed, "ended", 10 * minute);
    expect(activeRunMs(ended, 60 * minute)).toBe(3 * minute);
  });
});

describe("switching mode mid-session", () => {
  const minute = 60_000;
  const consultRun: FlywheelRun = { ...baseRun, autonomy: "consult", sentAutonomy: "consult" };

  it("keeps a live session going and remembers what the lead was last told", () => {
    const switched = withAutonomy(consultRun, "build");
    expect(switched).toMatchObject({
      status: "running",
      autonomy: "build",
      sentAutonomy: "consult",
    });
    expect(withAutonomy(switched, "consult")).toMatchObject({ sentAutonomy: "consult" });
  });

  it("reopens a finished Consult session in Build without its spent limits", () => {
    const ended = withStatus(
      { ...consultRun, deadlineAt: 5 * minute, iteration: 3, panelOpen: false },
      "ended",
      5 * minute,
    );
    const reopened = withAutonomy(ended, "build", 20 * minute);
    expect(reopened).toMatchObject({
      status: "running",
      autonomy: "build",
      resumeRequested: true,
      panelOpen: true,
      deadlineAt: null,
      maxIterations: 0,
      endedAt: null,
    });
    expect(activeRunMs(reopened, 21 * minute)).toBe(6 * minute);
  });
});

describe("decisions logged during a run", () => {
  it("separates a human follow-up from the lead's replies and automatic wakeups", () => {
    const prompt = { id: "start", role: "user", createdBy: "user", streaming: false };
    const reply = { id: "reply", role: "assistant", createdBy: "agent", streaming: false };
    const messages = [prompt, { ...prompt, id: "wake", createdBy: "system" }, reply];
    expect(iterationMessages(messages, -1, []).replies).toEqual([]);
    expect(iterationMessages(messages, 0, [])).toEqual({
      interruptedByUser: false,
      replies: [reply],
    });
    expect(
      iterationMessages([...messages, { ...prompt, id: "human" }, { ...reply, id: "chat" }], 0, [
        "reply",
      ]),
    ).toEqual({ interruptedByUser: true, replies: [] });
  });

  it("reads finished replies after the start message and numbers them by iteration", () => {
    const message = (id: string, role: string, text: string, streaming = false) => ({
      id,
      role,
      text,
      streaming,
    });
    const messages = [
      message("old", "assistant", "Decision: ignored. Why: before the run"),
      message("start", "user", "Build it\n<flywheel-session>...</flywheel-session>"),
      message("a1", "assistant", "Decision: use Vite. Why: it is already set up"),
      message("i2", "user", '<flywheel-iteration n="2">...</flywheel-iteration>'),
      message("a2", "assistant", "Decision: add tests"),
      message("a3", "assistant", "Decision: still streaming", true),
    ];
    expect(collectRunDecisions(messages, "start")).toEqual([
      { what: "use Vite", why: "it is already set up", iteration: 1, messageId: "a1" },
      { what: "add tests", why: null, iteration: 2, messageId: "a2" },
    ]);
    expect(collectRunDecisions(messages, undefined)).toEqual([]);
  });
});

describe("editing the prompt mid-run", () => {
  it("queues objective changes and new instructions for the next iteration", () => {
    expect(withPromptUpdate(baseRun, { objective: " Add a test ", instructions: " " })).toBe(
      baseRun,
    );
    const edited = withPromptUpdate(baseRun, { objective: "Add two tests", instructions: "" });
    expect(edited.objective).toBe("Add two tests");
    expect(edited.pendingNote).toBe("The user changed the objective to: Add two tests");
    const added = withPromptUpdate(edited, {
      objective: "Add two tests",
      instructions: "Skip docs",
    });
    expect(added.pendingNote).toBe(
      "The user changed the objective to: Add two tests\nNew instructions from the user: Skip docs",
    );
    expect(added.events[0]?.title).toBe("You updated the prompt");
  });
});

describe("usage balancing", () => {
  const antigravity = selection("antigravity", "gemini-4-neon");
  const now = Date.parse("2026-12-17T00:00:00Z");
  const reserves = { ...DEFAULT_FLYWHEEL_CONFIG.reserves, sessionPercent: 20 };
  const readings = (map: Record<string, QuotaReading>) => (s: ModelSelection) =>
    map[s.instanceId] ?? { session: null, weekly: null, unknown: true };
  const left = (session: number, weekly: number, sessionResetsAt: number | null = null) => ({
    session,
    weekly,
    sessionResetsAt,
    weeklyResetsAt: null,
    unknown: false,
  });
  const balance = (map: Record<string, QuotaReading>, minGain = 10, current = claude) =>
    pickBalanced({
      current,
      candidates: [claude, codex, antigravity],
      reserves,
      read: readings(map),
      minGain,
      now,
    });

  it("moves to the provider with clearly more room, judged by its tighter window", () => {
    const pick = balance({
      claudeAgent: left(40, 80),
      codex: left(95, 90),
      antigravity: left(90, 60),
    });
    expect(pick?.selection).toEqual(codex);
    expect(pick?.from.points).toBe(20);
  });

  it("stays when the gain is small or the current window resets soon", () => {
    expect(balance({ claudeAgent: left(60, 80), codex: left(65, 90) })).toBeNull();
    expect(
      balance({ claudeAgent: left(30, 80, now + 10 * 60_000), codex: left(95, 90) }),
    ).toBeNull();
  });

  it("prefers the window that resets sooner when room is close", () => {
    const pick = balance({
      claudeAgent: left(30, 80),
      codex: left(92, 90, now + 4 * 3_600_000),
      antigravity: left(90, 90, now + 3_600_000),
    });
    expect(pick?.selection).toEqual(antigravity);
  });

  it("does not let a sooner reset hide a candidate that clears the gain", () => {
    const pick = balance({
      claudeAgent: left(40, 80),
      codex: left(49, 90, now + 3_600_000),
      antigravity: left(53, 90, now + 4 * 3_600_000),
    });
    expect(pick?.selection).toEqual(antigravity);
  });

  it("never picks or leaves a provider that reports no usage", () => {
    expect(balance({ claudeAgent: left(30, 80) })).toBeNull();
    expect(balance({ codex: left(95, 95) })).toBeNull();
  });

  it("leaves a provider below its reserve for any with room, and the lead needs a big gain", () => {
    expect(balance({ claudeAgent: left(15, 80), codex: left(30, 90) }, 25)?.selection).toEqual(
      codex,
    );
    expect(balance({ claudeAgent: left(50, 80), codex: left(70, 90) }, 25)).toBeNull();
  });
});

describe("iteration evidence", () => {
  it("requires explicit acceptance of all current requirements and ignores examples", () => {
    const run = { ...baseRun, objective: "- [ ] Login\n~~~\n- [ ] Example\n~~~\n- [ ] Logout" };
    expect(acceptanceCriteria(run.objective).map((item) => item.text)).toEqual(["Login", "Logout"]);
    expect(requestAcceptance({ ...run, autonomy: "consult" }).status).toBe("running");
    const review = requestAcceptance(run);
    expect(review.status).toBe("paused");
    const all = new Set(["0", "1"]);
    const duplicate = requestAcceptance({ ...run, objective: "- [ ] Login\n- [ ] Login" });
    expect(acceptRun(duplicate, duplicate, new Set(["0"]))).toBe(duplicate);
    expect(withAutonomy(review, "consult").awaitingAcceptance).toBe(false);
    expect(
      resumeRunForWork({ ...review, pausedAt: 10, deadlineAt: 10, maxIterations: 1 }, 20),
    ).toMatchObject({ maxIterations: 2, deadlineAt: null, awaitingAcceptance: false });
    expect(acceptRun(review, review, new Set(["0"]))).toBe(review);
    expect(
      resumeRunForWork({ ...review, pausedAt: 10, deadlineAt: 100, maxIterations: 1 }, 20),
    ).toMatchObject({ deadlineAt: 110, maxIterations: 2 });
    expect(acceptRun(withStatus(review, "running"), review, all).status).toBe("running");
    const edited = withPromptUpdate(review, { objective: "- [ ] Other", instructions: "" });
    expect(acceptRun(edited, review, all)).toBe(edited);
    expect(acceptRun(review, review, all).status).toBe("ended");
  });
  it("keeps failures across turns until the same command passes and invalidates passes on edits", () => {
    const command = (id: string, input: string, exitCode = 0) => ({
      type: "command_execution" as const,
      id,
      input,
      exitCode,
    });
    const scoped = collectChecks(
      [],
      [
        command("a", "pnpm test foo.test.ts", 1),
        command("b", "pnpm test bar.test.ts"),
        { type: "file_change" },
        command("c", "pnpm typecheck", 1),
        command("d", "cd other; pnpm test foo", 1),
        command("e", "pnpm test:unit foo", 1),
      ],
    );
    expect(collectChecks(scoped, [command("f", "pnpm test")]).map((c) => c.id)).toEqual([
      "f",
      "e",
      "d",
      "c",
    ]);
    const failed = collectChecks([], [command("1", "cd apps/web; pnpm test private.ts", 1)]);
    const unrelated = collectChecks(failed, [
      { type: "file_change" },
      command("2", "pnpm test other.ts"),
      command("3", "pnpm typecheck && pnpm lint"),
    ]);
    expect(unrelated.map((check) => check.name)).toEqual([
      "pnpm typecheck && pnpm lint",
      "pnpm test",
      "pnpm test",
    ]);
    expect(blocksCompletion(unrelated)).toBe(true);
    expect(JSON.stringify(unrelated)).not.toContain("private.ts");
    const piped = collectChecks(unrelated, [
      command("4", "cd apps/web; pnpm test private.ts | tail -n 30"),
    ]);
    expect(piped[0]?.result).toBe("unknown");
    expect(blocksCompletion(piped)).toBe(true);
    const passed = collectChecks(piped, [command("5", "cd apps/web; pnpm test private.ts")]);
    expect(blocksCompletion(passed)).toBe(false);
    expect(blocksCompletion(collectChecks(passed, [{ type: "file_change" }]))).toBe(true);
  });

  it("tracks the same failing check across shell wrappers and unrelated successes", () => {
    const items = [
      { type: "command_execution", id: "prev", input: "pytest a", exitCode: 1 },
      { type: "command_execution", id: "current", input: "/bin/bash -lc 'pytest a'", exitCode: 1 },
      { type: "command_execution", id: "other", input: "pytest b", exitCode: 0 },
      { type: "command_execution", id: "lint", input: "vp lint", exitCode: 0 },
    ] as const;
    expect(
      failureStreaks([{ id: "prev", count: 3 }], items, collectChecks([], items.slice(1))),
    ).toEqual([{ id: "current", count: 4 }]);
  });
  it("keeps observed outcomes separate from claims and invalidates checks on edits", () => {
    const checks = collectChecks(
      [],
      [
        { type: "command_execution", id: "vp", input: "vp test run private.ts", exitCode: 0 },
        { type: "file_change" },
        { type: "command_execution", id: "pnpm", input: "pnpm run build", exitCode: 1 },
        { type: "command_execution", id: "tsc", input: "tsc --noEmit" },
        { type: "command_execution", id: "echo", input: "echo passed", exitCode: 0 },
        { type: "command_execution", id: "pytest", input: "pytest || true", exitCode: 0 },
      ],
    );
    expect(checks).toMatchObject([
      { id: "tsc", name: "tsc", result: "unknown" },
      { id: "pnpm", name: "pnpm run build", result: "failed" },
      { id: "vp", name: "vp test", result: "stale" },
    ]);
    expect(
      continuationReason({ resume: true, updated: false, status: "complete", detail: null }),
    ).toBe("Session resumed.");
  });
});

it("suggests checks only from recognized repo facts", () => {
  expect(
    detectWorkspace(
      '{"packageManager":"pnpm@10","scripts":{"test":"vitest","typecheck":"tsc","unsafe":"unsafe"}}',
    ),
  ).toEqual({ manager: "pnpm", scripts: ["test", "typecheck"], suggestion: "pnpm run test" });
  expect(detectWorkspace("{broken", "test: deps")).toMatchObject({ suggestion: "make test" });
  expect(detectWorkspace(undefined, undefined, "")).toMatchObject({
    suggestion: "python -m pytest",
  });
  expect(detectWorkspace()).toMatchObject({ suggestion: null });
});

describe("headless autopilot", () => {
  const initial = {
    ...baseRun,
    startMessageId: "first",
    maxIterations: 0,
    config: DEFAULT_FLYWHEEL_CONFIG,
  };
  function step(
    run: FlywheelRun,
    text = "FLYWHEEL: continue",
    options: {
      gate?: { passed: boolean; tail: string };
      limit?: boolean;
      codexLeft?: number | null;
      interrupted?: boolean;
      human?: boolean;
      fail?: boolean;
      remaining?: number;
      anchor?: string;
    } = {},
  ) {
    const n = run.iteration;
    const anchor =
      options.anchor ?? (n === 1 ? "first" : `flywheel:${run.threadId}:${run.startedAt}:${n}`);
    const projection = {
      messages: [
        { id: anchor, role: "user", createdBy: "user", text: "", streaming: false },
        {
          id: "reply" + n,
          role: options.human ? "user" : "assistant",
          createdBy: "user",
          text,
          streaming: false,
          runId: "run" + n,
        },
      ],
      runs:
        options.limit || options.interrupted
          ? [
              {
                id: "run" + n,
                userMessageId: anchor,
                status: options.limit ? "failed" : "interrupted",
              },
            ]
          : [],
      turnItems: options.fail
        ? Array.from({ length: n }, (_, i) => ({
            id: "c" + (i + 1),
            runId: "run" + (i + 1),
            type: "command_execution",
            input: "pnpm test",
            exitCode: 1,
          }))
        : [],
    };
    if (options.limit) projection.messages.pop();
    const available = [
      ["codex", "gpt-6.3-astra"],
      ["antigravity", "gemini-4-carbon", "gemini-4-neon"],
      ["claudeAgent", "claude-sonnet-5-5", "claude-opus-5-5"],
    ].map(([instanceId, ...models]) => ({
      instanceId,
      displayName: instanceId,
      isAvailable: true,
      enabled: true,
      models: models.map((slug) => ({ slug, name: slug })),
    })) as unknown as Parameters<typeof advanceFlywheel>[3];
    return advanceFlywheel(
      run,
      projection as unknown as Parameters<typeof advanceFlywheel>[1],
      "full-access",
      options.limit || options.codexLeft !== undefined ? available : [],
      [],
      [],
      (s) => ({
        session:
          s.instanceId === "codex" && options.codexLeft !== undefined
            ? options.codexLeft
            : (options.remaining ?? (s.instanceId === "claudeAgent" ? 70 : 90)),
        weekly: null,
        unknown: false,
      }),
      options.gate,
      options.limit ? { resetAt: null } : undefined,
    );
  }
  it("hands off to the same tier with the most room, excluding pinned roles until recovery", () => {
    const pinned = {
      ...initial,
      config: {
        ...initial.config,
        roles: initial.config.roles.map((role) => ({ ...role, model: codex })),
      },
    };
    const first = step(
      { ...pinned, reserveRunId: "run1" },
      "Verified the migration. Next, run the tests.",
      { codexLeft: 10, interrupted: true },
    );
    expect(first.turn?.modelSelection.model).toBe("gemini-4-neon");
    expect(first.turn?.message.text).toContain("Verified the migration");
    expect(first.run.reserveHolds).toEqual([{ ...codex, resetsAt: null }]);
    expect(first.run.teamBrief).not.toContain('"providerInstanceId":"codex"');
    expect(first.run.teamBrief).toContain("claudeAgent");
    expect(first.run.teamBrief).toContain("antigravity");
    const partial = step(first.run, undefined, { codexLeft: 12 });
    expect(partial.run.reserveHolds).toEqual(first.run.reserveHolds);
    expect(JSON.stringify(partial.run.subagentModels)).not.toContain("codex");
    const missing = step(partial.run, undefined, { codexLeft: null });
    expect(missing.run.reserveHolds).toEqual(first.run.reserveHolds);
    const full = step(missing.run, undefined, { codexLeft: 99 });
    expect(full.run.reserveHolds).toEqual([]);
    expect(full.run.teamBrief).toContain("codex");
    expect(full.run.events.some((event) => event.title === "Five-hour quota refilled")).toBe(true);
    expect(step(initial, undefined, { codexLeft: 11 }).run.lead).toEqual(codex);
    expect(step(initial, undefined, { codexLeft: 10, interrupted: true }).run.status).toBe(
      "paused",
    );
    const downgraded = {
      ...initial,
      config: { ...initial.config, fallbacks: [selection("claudeAgent", "claude-sonnet-5-5")] },
    };
    expect(step(downgraded, undefined, { codexLeft: 10 }).run.status).toBe("paused");
  });
  it("uses fallback instances only for failover and never routes to an off instance", () => {
    const configured = (providerRouting: FlywheelConfig["providerRouting"] = {}) => ({
      ...initial,
      config: { ...initial.config, providerRouting },
    });
    const fallback = configured({ antigravity: "fallback" });
    expect(step(fallback, undefined, { codexLeft: 10 }).run.lead).toEqual(claude);
    const onlyFallback = configured({ antigravity: "fallback", claudeAgent: "off" });
    const switched = step(onlyFallback, "", { limit: true }).run;
    expect(switched.lead.instanceId).toBe("antigravity");
    expect(switched.teamBrief).toContain("Reviewer (");
    expect(switched.teamBrief).toContain('target: {providerInstanceId: "antigravity"');
    expect(
      step(
        { ...onlyFallback, resumeRequested: true, limitedProviders: { codex: null } },
        undefined,
        { codexLeft: 90 },
      ).run.lead.instanceId,
    ).toBe("antigravity");
    expect(
      step({ ...onlyFallback, iteration: 3 }, undefined, { codexLeft: 40 }).run.handoffTo ?? null,
    ).toBeNull();
    expect(step(configured({ codex: "off" }), undefined, { codexLeft: 90 }).run.lead).toEqual(
      codex,
    );
    const off = configured({ antigravity: "off", claudeAgent: "off" });
    expect(step(off, undefined, { codexLeft: 10 }).run.status).toBe("paused");
    expect(
      step({ ...off, config: { ...off.config, autoResume: false } }, undefined, { codexLeft: 10 })
        .run.quotaWait,
    ).toBe(false);
  });

  it("keeps the user's fallback order ahead of automatic provider rankings", () => {
    const ordered = {
      ...initial,
      config: {
        ...initial.config,
        fallbacks: [claude, selection("antigravity", "gemini-4-neon")],
        providerRouting: { claudeAgent: "fallback" as const },
      },
    };
    expect(step(ordered, "", { limit: true }).run.lead).toEqual(claude);
  });

  it("applies a modest preference when ranking reserve and balance candidates", () => {
    const preferred = {
      ...initial,
      config: { ...initial.config, providerRouting: { claudeAgent: "prefer" as const } },
    };
    expect(step(preferred, undefined, { codexLeft: 10 }).run.lead.instanceId).toBe("antigravity");
    expect(step(preferred, undefined, { codexLeft: 10, remaining: 80 }).run.lead).toEqual(claude);
    expect(
      step({ ...preferred, iteration: 3 }, undefined, { codexLeft: 40, remaining: 80 }).run
        .handoffTo,
    ).toEqual(claude);
  });
  it("fails over without a reply despite stale quota, then avoids bouncing back to exhausted providers", () => {
    const limited = { limit: true };
    const first = step(initial, "", limited);
    expect(first.turn?.modelSelection.model).toBe("gemini-4-neon");
    expect(first.turn?.message.text).toContain("usage limit");
    const second = step(first.run, "", limited);
    expect(second.turn?.modelSelection.model).toBe("claude-opus-5-5");
    expect(step(second.run, "", limited).run.status).toBe("paused");
    expect(
      step({ ...initial, config: { ...initial.config, fallbacks: [claude] } }, "", limited).turn
        ?.modelSelection,
    ).toEqual(claude);
    expect(
      step(
        {
          ...initial,
          config: { ...initial.config, reserves: { ...initial.config.reserves, onReserve: "ask" } },
        },
        "",
        limited,
      ).run.status,
    ).toBe("awaitingApproval");
  });
  it("resumes a quota-exhausted session only once an approved same-tier model has room", () => {
    const limited = { limit: true };
    const exhausted = step(step(step(initial, "", limited).run, "", limited).run, "", limited).run;
    expect(exhausted.status).toBe("paused");
    expect(exhausted.quotaWait).toBe(false);
    const available = [
      ["codex", "gpt-6.3-astra"],
      ["antigravity", "gemini-4-carbon", "gemini-4-neon"],
      ["claudeAgent", "claude-sonnet-5-5", "claude-opus-5-5"],
    ].map(([instanceId, ...models]) => ({
      instanceId,
      displayName: instanceId,
      isAvailable: true,
      enabled: true,
      models: models.map((slug) => ({ slug, name: slug })),
    })) as unknown as Parameters<typeof quotaRecovered>[1];
    const left = (byProvider: Record<string, number>) => (s: { instanceId: string }) => ({
      session: byProvider[s.instanceId] ?? 5,
      weekly: null,
      unknown: false,
    });
    const recovered = (run: typeof exhausted, quota: Record<string, number>, now = 1000) =>
      quotaRecovered(run, available, [], [], left(quota), now);
    // Limits without a reset time stay until the user resumes, whatever stale meters say.
    expect(recovered(exhausted, { codex: 90, claudeAgent: 90 })).toBe(false);
    const timed = {
      ...exhausted,
      limitedProviders: { codex: 5000, antigravity: 5000, claudeAgent: 5000 },
    };
    expect(recovered(timed, { codex: 90 })).toBe(false);
    expect(recovered(timed, { codex: 90 }, 6000)).toBe(true);
    expect(recovered(timed, { codex: 8 }, 6000)).toBe(false);
    expect(quotaRecovered(timed, available, [], [], undefined, 6000)).toBe(true);
    expect(resumeRunForWork(timed, 1000).limitedProviders).toEqual({
      codex: 5000,
      antigravity: 5000,
    });
    const held = { ...exhausted, limitedProviders: {}, reserveHolds: [codex] };
    expect(recovered(held, { codex: 12 })).toBe(false);
    expect(recovered(held, { codex: 99 })).toBe(true);
    expect(
      recovered(
        { ...held, config: { ...initial.config, providerRouting: { codex: "off" } } },
        { codex: 99 },
      ),
    ).toBe(false);
    expect(
      recovered(
        { ...held, config: { ...initial.config, providerRouting: { claudeAgent: "off" } } },
        { claudeAgent: 60 },
      ),
    ).toBe(true);
    expect(recovered(held, { codex: 100 })).toBe(true);
    expect(resumeRunForWork(held).quotaWait).toBe(false);
  });
  it("waits only for runnable models with a meter hold or a known reset", () => {
    const single = {
      ...initial,
      config: {
        ...initial.config,
        providerRouting: { antigravity: "off", claudeAgent: "off" } as const,
      },
    };
    expect(step(single, "", { limit: true }).run.quotaWait).toBe(false);
    expect(step(single, undefined, { codexLeft: 10 }).run.quotaWait).toBe(true);
    expect(step(single, undefined, { remaining: 5 }).run.quotaWait).toBe(false);
    const timed = { ...single, limitedProviders: { codex: Number.MAX_SAFE_INTEGER } };
    expect(step(timed, undefined, { codexLeft: 90 }).run.quotaWait).toBe(true);
    const other = {
      ...initial,
      limitedProviders: { antigravity: Number.MAX_SAFE_INTEGER, claudeAgent: null },
    };
    expect(step(other, "", { limit: true }).run.quotaWait).toBe(true);
  });
  it("honors approval without forgetting the exhausted provider or losing the objective", () => {
    const ask = {
      ...initial,
      config: {
        ...initial.config,
        reserves: { ...initial.config.reserves, onReserve: "ask" as const },
      },
    };
    const pending = step(ask, "", { limit: true }).run;
    const approved = step(applyAction(pending, { type: "approve" }));
    expect(approved.turn?.modelSelection.model).toBe("gemini-4-neon");
    expect(approved.turn?.message.text).toContain(JSON.stringify(ask.objective));
    expect(step(approved.run, "", { limit: true }).run.pendingSwitch?.model).toBe(
      "claude-opus-5-5",
    );
    expect(step(initial, "", { limit: true, remaining: 1 }).run.status).toBe("paused");
  });
  it("enforces Consult on first send and every switch and restores Build", () => {
    const modes = { runtimeMode: "approval-required", interactionMode: "plan" };
    expect(flywheelTurnModes("consult", "full-access")).toEqual(modes);
    const consult = step(withAutonomy({ ...initial, buildRuntimeMode: "auto" }, "consult"));
    expect(consult.turn).toMatchObject(modes);
    expect(consult.turn?.message.text).toContain('interactionMode: "plan"');
    expect(step(consult.run).turn).toMatchObject(modes);
    expect(step(withAutonomy(consult.run, "build")).turn).toMatchObject({
      interactionMode: "default",
      runtimeMode: "auto",
    });
  });
  it("gates Build completion, retries failures with evidence, and pauses at four", () => {
    const run = { ...initial, config: { ...initial.config, verificationCommand: "pnpm test" } };
    const complete = "FLYWHEEL: complete";
    expect(step(run, complete)).toMatchObject({ verify: "pnpm test", turn: undefined });
    expect(step({ ...run, autonomy: "consult" }, complete).run.status).toBe("ended");
    const gate = { passed: false, tail: "assertion failed" };
    const failed = step(run, complete, { gate });
    expect(failed.turn?.message.text).toContain(gate.tail);
    expect(failed.run.checks?.[0]?.result).toBe("failed");
    expect(step({ ...run, gateFailures: 3 }, complete, { gate }).run.status).toBe("paused");
    const passed = step(failed.run, complete, { gate: { passed: true, tail: "" } });
    expect(passed.run.status).toBe("ended");
    expect(passed.run.checks?.[0]?.result).toBe("passed");
  });
  it("lets a passing verification supersede stale checks after edits but retains failures", () => {
    const checks = collectChecks(
      [],
      [
        { type: "command_execution", id: "check", input: "pnpm test", exitCode: 0 },
        { type: "file_change" },
      ],
    );
    expect(checks[0]?.result).toBe("stale");
    const run = {
      ...initial,
      checks,
      config: { ...initial.config, verificationCommand: "pnpm test" },
    };
    const gate = { passed: true, tail: "" };
    expect(step(run, "FLYWHEEL: complete", { gate }).run.status).toBe("ended");
    expect(step(run, "FLYWHEEL: complete", { gate, fail: true }).run.status).toBe("paused");
  });
  it("dispatches once per prompt and rolls back unsent changes", () => {
    const before = { ...initial, pendingNote: "keep this", teamBrief: "old", lowEffort: true };
    const next = step(before);
    expect(next.turn?.message.text).toContain("keep this");
    expect(step(next.run, "FLYWHEEL: continue", { anchor: "first" }).turn).toBeUndefined();
    expect(step(before).turn?.commandId).toBe(next.turn?.commandId);
    const changed = { ...next.run, lead: claude };
    expect(rollbackIteration(changed, before, changed)).toMatchObject({
      status: "paused",
      iteration: 1,
      pendingNote: "keep this",
      teamBrief: "old",
      lowEffort: true,
      lead: codex,
    });
  });
  it("pauses at two missing statuses or four consecutive failures", () => {
    const once = step(initial, "no marker");
    expect(once.turn).toBeDefined();
    expect(step(once.run, "no marker").run.status).toBe("paused");
    let run: FlywheelRun = initial;
    for (let i = 1; i <= 4; i++) {
      run = step(run, undefined, { fail: true }).run;
      expect(run.status).toBe(i === 4 ? "paused" : "running");
    }
  });
  it.each(["stale", "failed"] as const)("blocks completion with %s evidence", (result) => {
    const next = step(
      { ...initial, checks: [{ id: "c", name: "test", result }] },
      "FLYWHEEL: complete",
    );
    expect(next.run.status).toBe("paused");
    expect(next.run.statusDetail).toContain(result === "failed" ? "Review failed" : "outdated");
  });
  it("requires sign-off and lets a human resume either pause", () => {
    const review = step({ ...initial, objective: "- [ ] Done" }, "FLYWHEEL: complete").run;
    expect(review.awaitingAcceptance).toBe(true);
    expect(acceptRun(review, review, new Set(["0"])).status).toBe("ended");
    expect(step(resumeRunForWork(review)).turn).toBeDefined();
    const human = step(initial, "stop", { human: true }).run;
    expect(human.status).toBe("paused");
    expect(step(resumeRunForWork(human), "stop", { human: true }).turn).toBeDefined();
  });
  it("pauses at per-provider spend independent of reserves and preserves spend across resets", () => {
    const before = sampleBalance(undefined, 90, 100);
    const session = sampleBalance(before, 83, 100);
    expect(sampleBalance(session, null)).toEqual(session);
    expect(sampleBalance(session, 97, 200).spent).toBe(10);
    const run = {
      ...initial,
      summary: { ...sampleUsage(initial, [], []), quota: { codex: { session, weekly: before } } },
      config: { ...initial.config, maxQuotaSpend: 7 },
    };
    const paused = step(run);
    expect(paused.run.statusDetail).toContain("7%");
    expect(paused.run.status).toBe("paused");
    expect(paused.turn).toBeUndefined();
    expect(step({ ...run, config: initial.config }).turn).toBeDefined();
  });
  it("isolates concurrent threads and logs recovery", () => {
    const a = step(initial, undefined, { remaining: 13 }).run;
    const b = step(
      {
        ...initial,
        threadId: ThreadId.make("b"),
        config: {
          ...initial.config,
          reserves: { ...initial.config.reserves, reduceEffort: false },
        },
      },
      undefined,
      { remaining: 13 },
    ).run;
    expect(a.lowEffort).toBe(true);
    expect(b.lowEffort).toBe(false);
    const recovered = step(a).run;
    expect(recovered.lowEffort).toBe(false);
    expect(
      recovered.events.some((event) => event.title === "Restored normal reasoning effort"),
    ).toBe(true);
  });
});
