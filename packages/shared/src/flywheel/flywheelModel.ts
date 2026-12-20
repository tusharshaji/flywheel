import type { ModelSelection, ProviderInstanceId, RuntimeMode } from "@t3tools/contracts";

/**
 * Flywheel: a session controller layered on T3's existing primitives. The chat model leads; Team
 * roles become `delegate_task` targets; an autopilot queues follow-up iterations between turns.
 * Everything here is pure so the composer, the right panel and the autopilot agree on one model.
 */

export const FLYWHEEL_PROFILES = [
  { id: "auto", label: "Auto", description: "Match the profile to your idea." },
  {
    id: "frontend",
    label: "Frontend",
    description: "Interaction design, visual hierarchy and accessibility.",
  },
  { id: "backend", label: "Backend", description: "APIs, data integrity and service performance." },
  {
    id: "fullStack",
    label: "Full stack",
    description: "Coordinate interface and service changes.",
  },
  {
    id: "debugging",
    label: "Debugging",
    description: "Reproduce failures and prevent regressions.",
  },
  { id: "review", label: "Review", description: "Compare approaches and identify risks." },
  { id: "writing", label: "Writing", description: "Shape the message for its audience." },
  { id: "research", label: "Research", description: "Evaluate evidence and compare alternatives." },
] as const;

export type FlywheelProfileId = (typeof FLYWHEEL_PROFILES)[number]["id"];
export type FlywheelConcreteProfileId = Exclude<FlywheelProfileId, "auto">;

export const FLYWHEEL_PROFILE_TASKS: Record<FlywheelProfileId, readonly string[]> = {
  auto: ["Define success", "Check constraints", "Compare alternatives", "Verify results"],
  frontend: [
    "Interaction design",
    "Accessibility",
    "Responsive layout",
    "Error states",
    "Design consistency",
    "Visual QA",
    "Loading states",
    "Animation",
  ],
  backend: [
    "API contracts",
    "Data validation",
    "Integration tests",
    "Query performance",
    "Migrations",
    "Failure handling",
  ],
  fullStack: [
    "Interface design",
    "Service integration",
    "End-to-end tests",
    "Data model",
    "Accessibility",
    "Code review",
  ],
  debugging: ["Reproduce issue", "Find root cause", "Regression test", "Trace logs", "Verify fix"],
  review: [
    "Review changes",
    "Check edge cases",
    "Rank findings",
    "Suggest alternatives",
    "Verify evidence",
  ],
  writing: ["Outline", "Draft", "Edit for tone", "Check facts", "Proofread"],
  research: [
    "Collect sources",
    "Compare evidence",
    "Summarize findings",
    "Check assumptions",
    "Cite sources",
  ],
};

const DEFAULT_TASK_COUNT: Partial<Record<FlywheelProfileId, number>> = { frontend: 4 };

export const DURATION_PRESETS_MINUTES = [5, 15, 30, 45, 60, 120, 240, 480] as const;

export type FlywheelDuration =
  | { readonly kind: "minutes"; readonly minutes: number }
  | { readonly kind: "untilFinished" };

export type FlywheelSubagents =
  | { readonly mode: "asNeeded" }
  | { readonly mode: "limit"; readonly max: number; readonly concurrent: number }
  | { readonly mode: "none" };

/** Build edits files; Consult advises only. Both run without asking unless the user says otherwise. */
export type FlywheelAutonomy = "build" | "consult";

export function flywheelTurnModes(mode: FlywheelAutonomy, buildMode: RuntimeMode) {
  return mode === "consult"
    ? ({ interactionMode: "plan", runtimeMode: "approval-required" } as const)
    : ({ interactionMode: "default", runtimeMode: buildMode } as const);
}

/** When the lead commits in Build mode; "manual" leaves commits to the user. */
export type FlywheelCiLevel = "manual" | "endOfRun" | "milestones" | "everyIteration";
export const FLYWHEEL_CI_LEVELS: readonly FlywheelCiLevel[] = [
  "manual",
  "endOfRun",
  "milestones",
  "everyIteration",
];

export type FlywheelReserveAction = "switch" | "ask" | "pause";

export interface FlywheelReserves {
  /** Remaining percent of the five-hour (session) window to keep untouched. */
  readonly sessionPercent: number;
  /** Remaining percent of the weekly window to keep untouched. */
  readonly weeklyPercent: number;
  readonly onReserve: FlywheelReserveAction;
  /** Step reasoning effort down once a window is within five points of its reserve. */
  readonly reduceEffort: boolean;
}

export interface FlywheelRole {
  readonly id: string;
  readonly name: string;
  readonly mission: string;
  readonly builtIn: boolean;
  readonly enabled: boolean;
  /** Null follows the lead (the chat model). */
  readonly model: ModelSelection | null;
}

/** How automatic routing treats a provider instance; manual choices in chat are unaffected. */
export type FlywheelProviderRouting = "prefer" | "normal" | "fallback" | "off";

export function primaryProvider(routing: FlywheelProviderRouting | undefined) {
  return routing !== "off" && routing !== "fallback";
}

export function preferenceBonus(routing: FlywheelProviderRouting | undefined) {
  return routing === "prefer" ? 15 : 0;
}

export interface FlywheelTierOverride {
  /** Null routes the tier automatically. */
  readonly model: ModelSelection | null;
  readonly effort: string | null;
}

export interface FlywheelConfig {
  readonly version: 1;
  readonly profile: FlywheelProfileId;
  /** Tasks the user kept per profile; absent means the profile's defaults. */
  readonly tasks: Partial<Record<FlywheelProfileId, readonly string[]>>;
  readonly duration: FlywheelDuration;
  /** Zero means no iteration cap. */
  readonly maxIterations: number;
  readonly maxQuotaSpend?: number;
  readonly verificationCommand?: string;
  readonly subagents: FlywheelSubagents;
  /** Each independent feature gets one branch and PR, built by subagents; the lead reviews and merges them. */
  readonly branchPerSubagent: boolean;
  readonly autonomy: FlywheelAutonomy;
  readonly roles: readonly FlywheelRole[];
  readonly reserves: FlywheelReserves;
  /** Approved models to move to when the lead's quota reaches its reserve, in order. */
  readonly fallbacks: readonly ModelSelection[];
  /** Spread work across providers by usage left: subagents first, the lead rarely. */
  readonly balanceUsage: boolean;
  /** Keyed by provider instance id; absent means "normal". */
  readonly providerRouting?: Readonly<Record<string, FlywheelProviderRouting>>;
  readonly tierOverrides?: Partial<Record<FlywheelStrength, FlywheelTierOverride>>;
  /** Wake sessions paused for quota once a model has room again. */
  readonly autoResume?: boolean;
  /** Steer independent reviews onto a different provider than the one that wrote the changes. */
  readonly crossProviderReview?: boolean;
  readonly ciLevel?: FlywheelCiLevel;
}

const BUILT_IN_ROLES: readonly FlywheelRole[] = [
  {
    id: "ui",
    name: "UI specialist",
    mission: "Interface, interaction and visual quality.",
    builtIn: true,
    enabled: true,
    model: null,
  },
  {
    id: "backend",
    name: "Backend specialist",
    mission: "APIs, data and services.",
    builtIn: true,
    enabled: true,
    model: null,
  },
  {
    id: "quality",
    name: "Quality engineer",
    mission: "Tests, reproduction and verification.",
    builtIn: true,
    enabled: true,
    model: null,
  },
  {
    id: "reviewer",
    name: "Reviewer",
    mission: "Independent review of changes and risks.",
    builtIn: true,
    enabled: true,
    model: null,
  },
];

export const DEFAULT_FLYWHEEL_CONFIG: Required<FlywheelConfig> = {
  version: 1,
  profile: "auto",
  tasks: {},
  duration: { kind: "minutes", minutes: 60 },
  maxIterations: 0,
  maxQuotaSpend: 0,
  verificationCommand: "",
  subagents: { mode: "asNeeded" },
  branchPerSubagent: false,
  autonomy: "build",
  roles: BUILT_IN_ROLES,
  reserves: { sessionPercent: 10, weeklyPercent: 15, onReserve: "switch", reduceEffort: true },
  fallbacks: [],
  balanceUsage: true,
  providerRouting: {},
  tierOverrides: {},
  autoResume: true,
  crossProviderReview: true,
  ciLevel: "manual",
};

const ROUTING_VALUES = new Set<string>(["prefer", "normal", "fallback", "off"]);
const CI_LEVELS = new Set<string>(FLYWHEEL_CI_LEVELS);

// Decoding: stored config is untrusted, so every field falls back to its default.

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const asNumber = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const asString = (value: unknown, fallback: string) =>
  typeof value === "string" ? value : fallback;
const PROFILE_IDS = new Set<string>(FLYWHEEL_PROFILES.map((profile) => profile.id));

function decodeModelSelection(value: unknown): ModelSelection | null {
  if (!isRecord(value)) return null;
  if (typeof value.instanceId !== "string" || typeof value.model !== "string") return null;
  if (!value.instanceId.trim() || !value.model.trim()) return null;
  return {
    instanceId: value.instanceId as ProviderInstanceId,
    model: value.model,
    ...(Array.isArray(value.options)
      ? { options: value.options as ModelSelection["options"] }
      : {}),
  } as ModelSelection;
}

function decodeRoles(value: unknown): readonly FlywheelRole[] {
  const stored = Array.isArray(value) ? value.filter(isRecord) : [];
  const byId = new Map(stored.map((role) => [asString(role.id, ""), role]));
  const builtIn = BUILT_IN_ROLES.map((role) => {
    const saved = byId.get(role.id);
    return saved
      ? { ...role, enabled: saved.enabled !== false, model: decodeModelSelection(saved.model) }
      : role;
  });
  const custom = stored
    .filter((role) => role.builtIn !== true && !BUILT_IN_ROLES.some((r) => r.id === role.id))
    .map((role): FlywheelRole | null => {
      const id = asString(role.id, "").trim();
      const name = asString(role.name, "").trim();
      if (!id || !name) return null;
      return {
        id,
        name,
        mission: asString(role.mission, "").trim(),
        builtIn: false,
        enabled: role.enabled !== false,
        model: decodeModelSelection(role.model),
      };
    })
    .filter((role): role is FlywheelRole => role !== null);
  return [...builtIn, ...custom];
}

function decodeSubagents(value: unknown, fallback: FlywheelSubagents): FlywheelSubagents {
  if (!isRecord(value)) return fallback;
  if (value.mode === "none") return { mode: "none" };
  if (value.mode !== "limit") return { mode: "asNeeded" };
  const max = clamp(Math.round(asNumber(value.max, 4)), 1, 12);
  return {
    mode: "limit",
    max,
    concurrent: clamp(Math.round(asNumber(value.concurrent, 2)), 1, max),
  };
}

export function decodeFlywheelConfig(value: unknown): Required<FlywheelConfig> {
  if (!isRecord(value)) return DEFAULT_FLYWHEEL_CONFIG;
  const d = DEFAULT_FLYWHEEL_CONFIG;
  const duration: FlywheelDuration =
    isRecord(value.duration) && value.duration.kind === "untilFinished"
      ? { kind: "untilFinished" }
      : {
          kind: "minutes",
          minutes: clamp(
            Math.round(
              asNumber(
                isRecord(value.duration) ? value.duration.minutes : undefined,
                d.duration.kind === "minutes" ? d.duration.minutes : 60,
              ),
            ),
            1,
            24 * 60,
          ),
        };
  const subagents = decodeSubagents(value.subagents, d.subagents);
  const reserves = isRecord(value.reserves) ? value.reserves : {};
  const tasks: Partial<Record<FlywheelProfileId, readonly string[]>> = {};
  if (isRecord(value.tasks)) {
    for (const [profile, list] of Object.entries(value.tasks)) {
      if (!PROFILE_IDS.has(profile) || !Array.isArray(list)) continue;
      tasks[profile as FlywheelProfileId] = [
        ...new Set(
          list.filter((task): task is string => typeof task === "string" && !!task.trim()),
        ),
      ];
    }
  }
  return {
    version: 1,
    profile: PROFILE_IDS.has(asString(value.profile, ""))
      ? (value.profile as FlywheelProfileId)
      : d.profile,
    tasks,
    duration,
    maxQuotaSpend: clamp(Math.round(asNumber(value.maxQuotaSpend, 0)), 0, 100),
    verificationCommand: asString(value.verificationCommand, "").slice(0, 4096),
    maxIterations: clamp(Math.round(asNumber(value.maxIterations, 0)), 0, 500),
    subagents,
    branchPerSubagent: value.branchPerSubagent === true,
    autonomy: value.autonomy === "consult" ? "consult" : "build",
    roles: decodeRoles(value.roles),
    reserves: {
      sessionPercent: clamp(
        Math.round(
          asNumber(reserves.sessionPercent, DEFAULT_FLYWHEEL_CONFIG.reserves.sessionPercent),
        ),
        0,
        90,
      ),
      weeklyPercent: clamp(Math.round(asNumber(reserves.weeklyPercent, 15)), 0, 90),
      onReserve:
        reserves.onReserve === "ask" || reserves.onReserve === "pause"
          ? reserves.onReserve
          : "switch",
      reduceEffort: reserves.reduceEffort !== false,
    },
    fallbacks: Array.isArray(value.fallbacks)
      ? value.fallbacks.map(decodeModelSelection).filter((s): s is ModelSelection => s !== null)
      : [],
    balanceUsage: value.balanceUsage !== false,
    providerRouting: isRecord(value.providerRouting)
      ? Object.fromEntries(
          Object.entries(value.providerRouting).filter(
            (entry): entry is [string, FlywheelProviderRouting] =>
              typeof entry[1] === "string" && ROUTING_VALUES.has(entry[1]) && entry[1] !== "normal",
          ),
        )
      : {},
    tierOverrides: decodeTierOverrides(value.tierOverrides),
    autoResume: value.autoResume !== false,
    crossProviderReview: value.crossProviderReview !== false,
    ciLevel: decodeCiLevel(value.ciLevel),
  };
}

function decodeCiLevel(value: unknown): FlywheelCiLevel {
  return typeof value === "string" && CI_LEVELS.has(value) ? (value as FlywheelCiLevel) : "manual";
}

function decodeTierOverrides(value: unknown): NonNullable<FlywheelConfig["tierOverrides"]> {
  if (!isRecord(value)) return {};
  const result: Partial<Record<FlywheelStrength, FlywheelTierOverride>> = {};
  for (const strength of ["light", "standard", "strong"] as const) {
    const entry = value[strength];
    if (!isRecord(entry)) continue;
    const model = entry.model == null ? null : decodeModelSelection(entry.model);
    const effort = typeof entry.effort === "string" && entry.effort ? entry.effort : null;
    if (model || effort) result[strength] = { model, effort };
  }
  return result;
}

export interface FlywheelPresetSettings {
  readonly duration: FlywheelDuration;
  readonly maxIterations: number;
  readonly autonomy: FlywheelAutonomy;
  readonly ciLevel: FlywheelCiLevel;
  readonly balanceUsage?: boolean;
}

export interface FlywheelPreset {
  readonly id: string;
  readonly name: string;
  readonly builtIn: boolean;
  readonly settings: FlywheelPresetSettings;
}

export const BUILT_IN_FLYWHEEL_PRESETS: readonly FlywheelPreset[] = [
  {
    id: "feature",
    name: "Feature",
    builtIn: true,
    settings: {
      duration: { kind: "untilFinished" },
      maxIterations: 12,
      autonomy: "build",
      ciLevel: "milestones",
    },
  },
  {
    id: "quickFix",
    name: "Quick fix",
    builtIn: true,
    settings: {
      duration: { kind: "untilFinished" },
      maxIterations: 5,
      autonomy: "build",
      ciLevel: "endOfRun",
    },
  },
  {
    id: "overnight",
    name: "Overnight",
    builtIn: true,
    settings: {
      duration: { kind: "minutes", minutes: 240 },
      maxIterations: 0,
      autonomy: "build",
      ciLevel: "milestones",
      balanceUsage: true,
    },
  },
  {
    id: "audit",
    name: "Audit",
    builtIn: true,
    settings: {
      duration: { kind: "untilFinished" },
      maxIterations: 6,
      autonomy: "consult",
      ciLevel: "manual",
    },
  },
];

export function applyFlywheelPreset<Config extends FlywheelConfig>(
  config: Config,
  preset: FlywheelPreset,
): Config {
  const { duration, maxIterations, autonomy, ciLevel, balanceUsage } = preset.settings;
  return {
    ...config,
    duration,
    maxIterations,
    autonomy,
    ciLevel,
    ...(balanceUsage === undefined ? {} : { balanceUsage }),
  };
}

/** A custom preset; saving under an existing name replaces that preset, since the id follows it. */
export function presetFromConfig(name: string, config: FlywheelConfig): FlywheelPreset {
  const trimmed = name.trim();
  const slug = trimmed.toLowerCase().replace(/\s+/g, "-");
  return {
    id: `custom:${slug}`,
    name: trimmed,
    builtIn: false,
    settings: {
      duration: config.duration,
      maxIterations: config.maxIterations,
      autonomy: config.autonomy,
      ciLevel: config.ciLevel ?? "manual",
      balanceUsage: config.balanceUsage,
    },
  };
}

/** Keyword heuristics, ordered so specific intents (debugging, writing) beat broad ones. */
export function suggestProfile(idea: string): FlywheelConcreteProfileId | "auto" {
  const text = idea.toLowerCase();
  const ui =
    /design|mobile|checkout|frontend|front.end|css|layout|\bui\b|\bux\b|visual|colou?r|typograph|dashboard|landing page|interface|accessib|button|screen|toggle|dark mode|theme|component|modal|dialog|\bform\b|navbar|sidebar|menu|animation|responsive|tailwind|react|settings page|\bpage\b/.test(
      text,
    );
  const api = /back.end|backend|database|migration|query|api|server|sql|endpoint|webhook/.test(
    text.replace(/without changing (the )?api|keep.{0,18}api (intact|unchanged)/g, ""),
  );
  if (/debug|broken|crash|regression|failing|fix (a |the )?bug|error message|exception/.test(text))
    return "debugging";
  if (
    /\b(email|blog|article|newsletter|speech|copywriting|rewrite|essay|press release|cover letter|resume|story|poem|caption)\b/.test(
      text,
    )
  )
    return "writing";
  if (/\bresearch|market analysis|compare|investigate|literature/.test(text)) return "research";
  // The first verb carries the intent: "implement X and have the Reviewer review it" is a build.
  const reviewAt = text.search(/\baudit\b|\breview\b|critique|assess/);
  const buildAt = text.search(/\b(add|implement|build|create|make|refactor|migrate|develop)\b/);
  if (reviewAt >= 0 && (buildAt < 0 || reviewAt < buildAt)) return "review";
  if (ui && !api) return "frontend";
  if (api && !ui) return "backend";
  if (
    ui ||
    api ||
    /app|implement|code|web|deploy|build a|software|platform|script|feature|develop|full.stack/.test(
      text,
    )
  )
    return "fullStack";
  return "auto";
}

export function resolveProfile(config: FlywheelConfig, idea: string): FlywheelProfileId {
  return config.profile === "auto" ? suggestProfile(idea) : config.profile;
}

export function profileLabel(profile: FlywheelProfileId): string {
  return FLYWHEEL_PROFILES.find((entry) => entry.id === profile)?.label ?? "Auto";
}

export function defaultTasks(profile: FlywheelProfileId): readonly string[] {
  return FLYWHEEL_PROFILE_TASKS[profile].slice(0, DEFAULT_TASK_COUNT[profile] ?? 3);
}

export function selectedTasks(config: FlywheelConfig, profile: FlywheelProfileId) {
  return config.tasks[profile] ?? defaultTasks(profile);
}

export function toggleTask(
  config: FlywheelConfig,
  profile: FlywheelProfileId,
  task: string,
): FlywheelConfig {
  const current = selectedTasks(config, profile);
  const next = current.includes(task) ? current.filter((t) => t !== task) : [...current, task];
  return { ...config, tasks: { ...config.tasks, [profile]: next } };
}

export function formatDuration(duration: FlywheelDuration): string {
  if (duration.kind === "untilFinished") return "Until finished";
  const { minutes } = duration;
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}h${rest ? ` ${rest}m` : ""}`;
}

export function pluralize(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function formatSubagents(subagents: FlywheelSubagents): string {
  if (subagents.mode === "asNeeded") return "As needed";
  if (subagents.mode === "none") return "Lead only";
  return `Up to ${subagents.max}`;
}

function enabledRoles(config: FlywheelConfig) {
  return config.roles.filter((role) => role.enabled);
}

export function newCustomRoleId(existing: readonly FlywheelRole[]): string {
  let index = existing.length + 1;
  while (existing.some((role) => role.id === `custom-${index}`)) index += 1;
  return `custom-${index}`;
}

// Promptmaxxing: rewrite a rough idea into a role-framed brief. Sections stay editable.

export const BRIEF_SECTIONS = [
  "role",
  "objective",
  "focus",
  "approach",
  "constraints",
  "verify",
  "deliverable",
] as const;
export type BriefSectionId = (typeof BRIEF_SECTIONS)[number];
export type BriefSections = Record<BriefSectionId, string>;

export const BRIEF_SECTION_LABELS: Record<BriefSectionId, string> = {
  role: "Role",
  objective: "Objective",
  focus: "Focus",
  approach: "Approach",
  constraints: "Constraints",
  verify: "Verify",
  deliverable: "Deliverable",
};

const GUIDES: Record<FlywheelProfileId, readonly [role: string, method: string, checks: string]> = {
  auto: [
    "a senior engineer who turns a loose request into a precise plan and a verified result",
    "Identify the intended audience, constraints and useful outcome before acting.",
    "Check the result against the original request. Flag any unresolved ambiguity.",
  ],
  frontend: [
    "a senior frontend engineer specializing in accessible interaction design",
    "Map the main user journey first. Apply visual hierarchy, recognition over recall, visible system status, error prevention and recovery. Reuse the product's existing design system and components rather than inventing new ones.",
    "Check the main path, error and empty states, keyboard order, focus visibility and contrast at narrow and wide widths.",
  ],
  backend: [
    "a senior backend engineer specializing in API design and data integrity",
    "Trace the request through validation, business logic and persistence. Preserve public contracts unless explicitly asked to change them.",
    "Check valid and invalid inputs, retries, concurrency, failure recovery and regression coverage.",
  ],
  fullStack: [
    "a senior full-stack engineer specializing in product delivery",
    "Trace the user journey across the interface, service boundary and storage. Define the smallest complete change and follow existing conventions.",
    "Verify the main journey end to end, plus one failure path. Identify compatibility risks.",
  ],
  debugging: [
    "a senior debugging engineer specializing in root-cause analysis",
    "Reproduce the failure first. Isolate the first incorrect state and separate evidence from hypotheses. Prefer the smallest fix that addresses the cause, not the symptom.",
    "Add or describe a regression test that fails before the fix and passes after it. Check neighboring behavior.",
  ],
  review: [
    "an independent technical reviewer",
    "Inspect the existing design before judging it. Rank findings by impact and confidence. Separate confirmed defects from preferences.",
    "Tie every finding to evidence and give a concrete way to verify each proposed change.",
  ],
  writing: [
    "an editor specializing in clear, audience-focused writing",
    "Lead with what the reader needs. Keep the intended voice, preserve facts and cut filler.",
    "Read the draft from the recipient's perspective. Check clarity, factual accuracy and the intended next step.",
  ],
  research: [
    "a research analyst specializing in evidence synthesis",
    "Define comparison criteria before weighing alternatives. Prefer primary sources and distinguish observations from inference.",
    "Check the strongest counterargument, name missing evidence and state what would change the conclusion.",
  ],
};

/** Narrower personas when the idea names a well-known domain inside a profile. */
const SPECIALIZATIONS: ReadonlyArray<{
  readonly profiles: readonly FlywheelProfileId[];
  readonly pattern: RegExp;
  readonly role: string;
  readonly approach?: string;
  readonly verify?: string;
}> = [
  {
    profiles: ["frontend", "fullStack"],
    pattern: /checkout|payment|\bpay\b|billing/,
    role: "a senior product engineer specializing in checkout flows and accessible forms",
    approach:
      "Keep the total and the primary action visible together. Use familiar field labels, autofill and inline validation. Preserve entries after an error and show a clear pending state to prevent duplicate submissions.",
    verify:
      "Test a successful payment, invalid details, a declined payment and a slow response. Check keyboard navigation, touch targets, focus recovery and contrast.",
  },
  {
    profiles: ["frontend", "fullStack"],
    pattern: /dashboard|chart|analytics|metric/,
    role: "a senior frontend engineer specializing in data-dense dashboards",
    approach:
      "Decide the one question each view answers. Order information by importance, keep units and scales honest, and make loading, empty and error states explicit.",
  },
  {
    profiles: ["backend"],
    pattern: /slow|query|sql|index|performance/,
    role: "a senior database engineer specializing in query performance",
    approach:
      "Establish a reproducible baseline with representative data. Inspect the query plan and find the most expensive operation before proposing an index or rewrite.",
    verify:
      "Compare results and timings under the same load. Check write overhead and include a rollback plan.",
  },
  {
    profiles: ["backend", "fullStack"],
    pattern: /auth|login|sign.?in|session|oauth|permission/,
    role: "a senior security-minded engineer specializing in authentication and authorization",
    verify:
      "Check expired and revoked sessions, privilege boundaries, rate limits and error messages that do not leak account details.",
  },
  {
    profiles: ["writing"],
    pattern: /email|letter/,
    role: "a communications editor specializing in professional correspondence",
  },
  {
    profiles: ["review"],
    pattern: /design|interface|usability|\bux\b|\bui\b/,
    role: "a senior UX reviewer specializing in usability and accessibility",
    approach: GUIDES.frontend[1],
    verify: GUIDES.frontend[2],
  },
];

export function buildBriefSections(input: {
  readonly idea: string;
  readonly profile: FlywheelProfileId;
  readonly tasks: readonly string[];
  readonly autonomy: FlywheelAutonomy;
}): BriefSections {
  const text = input.idea.toLowerCase();
  let [role, approach, verify] = GUIDES[input.profile];
  const special = SPECIALIZATIONS.find(
    (entry) => entry.profiles.includes(input.profile) && entry.pattern.test(text),
  );
  if (special) {
    role = special.role;
    approach = special.approach ?? approach;
    verify = special.verify ?? verify;
  }
  const consult = input.autonomy === "consult";
  return {
    role: role ? `You are ${role}.` : "",
    objective: input.idea.trim(),
    focus: input.tasks.length ? `Focus on ${input.tasks.join(", ").toLowerCase()}.` : "",
    approach,
    constraints: consult
      ? "Advise only. Do not edit files. Explain the trade-offs and recommend a next step."
      : "Follow the project's existing conventions. Keep changes scoped to the objective.",
    verify: consult ? `Recommend how to verify the result. ${verify}` : verify,
    deliverable:
      input.profile === "writing"
        ? "Return a ready-to-send draft."
        : input.profile === "research"
          ? "Include sources and note uncertainty."
          : consult
            ? "Give a prioritized recommendation."
            : "Summarize the changes, the evidence they work, and any unresolved issues.",
  };
}

export function defaultBriefSectionsEnabled(sections: BriefSections) {
  return Object.fromEntries(
    BRIEF_SECTIONS.map((id) => [id, id === "deliverable" ? false : sections[id].trim() !== ""]),
  ) as Record<BriefSectionId, boolean>;
}

export function composeBrief(
  sections: BriefSections,
  enabled: Readonly<Record<BriefSectionId, boolean>>,
) {
  return BRIEF_SECTIONS.filter((id) => (enabled[id] || id === "objective") && sections[id].trim())
    .map((id) => sections[id].trim())
    .join("\n\n");
}

// The session contract the lead receives with the first message.

const FLYWHEEL_STATUS_PREFIX = "FLYWHEEL:";
export type FlywheelLeadStatus = "continue" | "complete" | "blocked" | "exhausted";

export interface FlywheelRoleTarget {
  readonly role: FlywheelRole;
  /** The model the role runs on, resolved (Auto roles follow the lead). */
  readonly selection: ModelSelection;
  readonly modelLabel: string;
  readonly providerLabel: string;
  readonly followsLead: boolean;
}

export type FlywheelStrength = "light" | "standard" | "strong";
export const STRENGTHS: readonly FlywheelStrength[] = ["light", "standard", "strong"];

/** The models Flywheel picked for each strength, best first, labelled for the lead. */
export type TeamModels = Readonly<
  Record<
    FlywheelStrength,
    readonly {
      readonly selection: ModelSelection;
      readonly label: string;
      readonly effort: string | null;
    }[]
  >
>;

const STRENGTH_USE: Record<FlywheelStrength, string> = {
  light: "search, reading, small edits and routine checks",
  standard: "ordinary implementation and tests",
  strong: "design, hard bugs, risky changes and reviews",
};

/** The strength a role usually needs; the lead can pick another per task. */
function roleStrength(role: FlywheelRole): FlywheelStrength {
  return role.id === "reviewer" ? "strong" : "standard";
}

function targetText(selection: ModelSelection) {
  // delegate_task takes options as an object keyed by option id.
  const options = selection.options?.length
    ? `, options: ${JSON.stringify(Object.fromEntries(selection.options.map((option) => [option.id, option.value])))}`
    : "";
  return `{providerInstanceId: "${selection.instanceId}", model: "${selection.model}"${options}}`;
}

export function resolveRoleTargets(input: {
  readonly config: FlywheelConfig;
  readonly lead: ModelSelection;
  readonly describe: (selection: ModelSelection) => {
    readonly modelLabel: string;
    readonly providerLabel: string;
  };
}): FlywheelRoleTarget[] {
  return enabledRoles(input.config).map((role) => {
    const pinned =
      role.model && primaryProvider(input.config.providerRouting?.[role.model.instanceId]);
    const selection = pinned ? role.model : input.lead;
    return { role, selection, followsLead: !pinned, ...input.describe(selection) };
  });
}

function describeSubagentPolicy(subagents: FlywheelSubagents) {
  if (subagents.mode === "none")
    return "Work alone. Do not delegate to subagents; do every task yourself.";
  if (subagents.mode === "limit")
    return `Delegate when it helps, with at most ${pluralize(subagents.max, "subagent")} in total and at most ${subagents.concurrent} running at once.`;
  return "Delegate to subagents as needed: give a specialist a task when parallel or specialized work will finish sooner or better, and keep small tasks yourself.";
}

const BRANCH_PER_SUBAGENT_LINE = [
  "Branches and pull requests: first split the objective into independent features, so that two features rarely touch the same files. Each feature gets one branch named flywheel/<feature> and one pull request, and one editing subagent works on it at a time. Run independent features in parallel within the subagent limits.",
  'Pass isolation: "worktree" to every delegate_task that may edit files. The subagent that starts a feature creates its branch, commits, pushes and opens the pull request with pull_request_create. Later work on the same feature (tests, fixes, follow-ups) waits for the previous editor to finish, then goes to a new worktree delegate_task whose task says: fetch the feature branch, check out its remote tip detached (git refuses a branch checked out in another worktree), make the changes and push HEAD to that same branch; never open another PR. Subagents that only read, such as reviewers, get no branch. No subagent pushes to or merges into the default branch.',
  "When a subagent reports its PR, review it (delegate to the Reviewer when that role is enabled): its checks pass and it does what its task asked. Merge approved PRs one at a time with pull_request_merge. A PR that needs work (failing checks, review findings, or conflicts after an earlier merge) goes to a new worktree delegate_task whose task says to check out the branch's remote tip detached, rebase onto the updated default branch, fix what you list, and push HEAD to that same branch with --force-with-lease, not open a new PR.",
  "If the project has no remote or pull request support, keep each feature on its own branch and, after review, merge the branches locally yourself one at a time.",
  "In your final reply, list the PRs merged and any left open, with why.",
].join(" ");

const BUILD_MODE_LINE =
  "Mode: Build. Work autonomously: make decisions, edit files, run commands and tests without waiting for approval, unless an action is destructive or irreversible outside this project.";
const CONSULT_MODE_LINE =
  "Mode: Consult (READ-ONLY). Do NOT create, edit, move or delete any file, and do not run commands that change the project, its git state or the machine (no installs, writes, formatters, migrations or commits). Reading files and running read-only commands is fine. Propose every change as a diff or exact steps the user can apply. This overrides any request in the objective to make the change yourself.";

const CI_CADENCE: Record<Exclude<FlywheelCiLevel, "manual">, string> = {
  endOfRun:
    "make one clean commit at the end of the session, only after verification passes; do not commit along the way.",
  milestones: "commit each coherent feature or fix once its checks pass.",
  everyIteration:
    "commit at the end of every iteration whose changes pass checks, as small atomic commits.",
};
const CI_REMINDER: Record<Exclude<FlywheelCiLevel, "manual">, string> = {
  endOfRun: "one clean commit at the end, only after verification passes.",
  milestones: "commit each finished feature or fix once its checks pass.",
  everyIteration: "commit this iteration's changes once they pass checks.",
};

/** The Build-mode commit rule, or null when commits are left to the user. */
export function commitCadenceLine(config: FlywheelConfig): string | null {
  const level = config.ciLevel ?? "manual";
  if (level === "manual" || config.autonomy === "consult") return null;
  const branches = config.branchPerSubagent && config.subagents.mode !== "none";
  const merge =
    level === "milestones" && branches ? " Merge each reviewed PR once it is ready." : "";
  const push = branches
    ? "Push only through the branch and pull request workflow."
    : "Never push unless the user asked you to.";
  return `Commits: ${CI_CADENCE[level]}${merge} ${push}`;
}

const CADENCE_CHANGE_PREFIX =
  "The user changed the commit cadence. This replaces any earlier Commits line:";

export function withoutCadenceChange(note: string | null | undefined) {
  if (!note?.includes(CADENCE_CHANGE_PREFIX)) return note || null;
  return (
    note
      .split("\n")
      .filter((line) => !line.startsWith(CADENCE_CHANGE_PREFIX))
      .join("\n") || null
  );
}

/** Tells the lead the user changed the commit cadence mid-run. */
export function cadenceChangeNote(config: FlywheelConfig) {
  return `${CADENCE_CHANGE_PREFIX} ${commitCadenceLine(config) ?? "Commits: leave committing to the user; do not commit unless they ask."}`;
}

/** Tells the lead the user switched the session between Build and Consult mid-run. */
export function modeChangeNote(autonomy: FlywheelAutonomy) {
  return autonomy === "consult"
    ? `The user switched this session to Consult mode. This replaces the Mode line from the start of the session: ${CONSULT_MODE_LINE} Stop editing now and tell any running subagents to stop editing.`
    : `The user switched this session to Build mode. This replaces the Mode line from the start of the session: ${BUILD_MODE_LINE} Carry out the changes you proposed, then test and verify them; subagents may now edit files.`;
}

/**
 * The subagent policy and team roster. Sent with the contract, and again in full whenever it
 * changes mid-run (settings edits, or subagents moving to another provider).
 */
export function buildTeamBrief(input: {
  readonly config: FlywheelConfig;
  readonly roles: readonly FlywheelRoleTarget[];
  /** When present, roles without their own model take a strength's target instead of the lead. */
  readonly models?: TeamModels | null;
}) {
  const { config } = input;
  const consult = config.autonomy === "consult";
  const models = input.models ?? null;
  const strengths = STRENGTHS.filter((strength) => (models?.[strength].length ?? 0) > 0);
  if (models !== null && strengths.length > 0 && config.subagents.mode !== "none") {
    const modelLines = strengths.map((strength) => {
      const [best, next] = models[strength];
      const describe = (pick: NonNullable<typeof best>) =>
        `target: ${targetText(pick.selection)} (${pick.label}${pick.effort ? `, ${pick.effort} reasoning` : ""})`;
      const alternative =
        next && next.selection.instanceId !== best?.selection.instanceId
          ? `; on another provider: ${describe(next)}`
          : "";
      return `- ${strength} (${STRENGTH_USE[strength]}): ${best ? describe(best) : ""}${alternative}`;
    });
    const roleLines = input.roles.length
      ? input.roles.map((target) =>
          target.followsLead
            ? `- ${target.role.name} (${target.role.mission || "custom role"}): usually ${roleStrength(target.role)}`
            : `- ${target.role.name} (${target.role.mission || "custom role"}): always target: ${targetText(target.selection)} (${target.providerLabel} · ${target.modelLabel}, chosen by the user)`,
        )
      : ["- No specialist roles are enabled; pick a strength per task yourself."];
    const team = [
      "Models: for every delegate_task, decide how strong a model the task needs, then pass that strength's exact `target` object as the `target` parameter, for example",
      '  delegate_task({ title: "<role name>: <task>", task: "...", target: {providerInstanceId: "...", model: "..."} })',
      "Flywheel picks these from every provider's usage left and refreshes them between iterations, so use the latest list. Always pass `target`: without it the child runs on your model." +
        (config.crossProviderReview === false
          ? ""
          : " A review should run on a different provider than the one that made the changes, so use the alternative when the first strong target's provider wrote them."),
      ...modelLines,
      'Roles: start each delegate_task title with the role name and a colon, such as "<role name>: <task>".',
      ...roleLines,
      consult
        ? 'This session is read-only: pass interactionMode: "plan" and runtimeMode: "approval-required" to delegate_task and tell every subagent not to create, edit or delete files and to return proposals instead.'
        : "",
    ]
      .filter(Boolean)
      .join("\n");
    return [
      `Subagents: ${describeSubagentPolicy(config.subagents)}`,
      team,
      config.branchPerSubagent && !consult ? BRANCH_PER_SUBAGENT_LINE : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  const roleLines = input.roles.length
    ? input.roles
        .map((target) => {
          const gloss = target.followsLead
            ? ""
            : ` (${target.providerLabel} · ${target.modelLabel})`;
          return `- ${target.role.name} (${target.role.mission || "custom role"}): target: ${targetText(target.selection)}${gloss}`;
        })
        .join("\n")
    : "- No specialist roles are enabled; do the work yourself.";
  const team = [
    "Team: to delegate to a role, call delegate_task with that role's exact `target` object below as its `target` parameter, for example",
    '  delegate_task({ title: "<role name>: <task>", task: "...", target: {providerInstanceId: "...", model: "..."} })',
    'Always pass `target`: without it the child runs on your model, not the role\'s. Start each delegate_task title with the role name and a colon, such as "<role name>: <task>".',
    consult
      ? 'This session is read-only: pass interactionMode: "plan" and runtimeMode: "approval-required" to delegate_task and tell every subagent not to create, edit or delete files and to return proposals instead.'
      : "",
    roleLines,
  ]
    .filter(Boolean)
    .join("\n");
  return [
    `Subagents: ${describeSubagentPolicy(config.subagents)}`,
    config.subagents.mode === "none" ? "" : team,
    config.branchPerSubagent && !consult && config.subagents.mode !== "none"
      ? BRANCH_PER_SUBAGENT_LINE
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildFlywheelContract(input: {
  readonly config: FlywheelConfig;
  readonly profile: FlywheelProfileId;
  readonly tasks: readonly string[];
  readonly roles: readonly FlywheelRoleTarget[];
  readonly models?: TeamModels | null;
  readonly leadLabel: string;
}) {
  const { config } = input;
  const duration =
    config.duration.kind === "untilFinished"
      ? "Work until the objective is fully done and verified, then stop."
      : `You have about ${formatDuration(config.duration)}. Finish the objective first, then use the remaining time on meaningful improvements and verification. Do not churn working code just to use time.`;
  const iterations =
    config.maxIterations > 0
      ? ` Stop after at most ${pluralize(config.maxIterations, "iteration")}.`
      : "";
  const consult = config.autonomy === "consult";
  const autoDefaults = defaultTasks("auto");
  const defaultFocus =
    input.profile === "auto" &&
    input.tasks.length === autoDefaults.length &&
    input.tasks.every((task, index) => task === autoDefaults[index]);
  const reviews =
    config.subagents.mode !== "none" && input.roles.some((target) => target.role.id === "reviewer");
  return [
    "<flywheel-session>",
    `You are the lead of a Flywheel session (${profileLabel(input.profile)} profile) running on ${input.leadLabel}.`,
    consult ? CONSULT_MODE_LINE : BUILD_MODE_LINE,
    `Time: ${duration}${iterations}`,
    input.tasks.length && !defaultFocus ? `Focus areas: ${input.tasks.join(", ")}.` : "",
    buildTeamBrief({ config, roles: input.roles, models: input.models ?? null }),
    commitCadenceLine(config) ?? "",
    consult
      ? `Work in iterations: investigate, then propose changes as diffs or exact steps for the user to apply, ${reviews ? "get an independent review of the proposal, then refine it" : "then check and refine the proposal"}. Each iteration must have a purpose you can state.`
      : `Work in iterations: plan, implement, test, ${reviews ? "get an independent review, then fix what it found" : "then fix what you find"}. Each iteration must have a purpose you can state.`,
    'Decision log: for every significant decision write one line in your reply: "Decision: <what>. Why: <reason>". These lines are shown to the user in the Flywheel panel.',
    `End every reply with exactly one status line: "${FLYWHEEL_STATUS_PREFIX} continue" when more worthwhile work remains, "${FLYWHEEL_STATUS_PREFIX} complete" when the objective is done and verified, "${FLYWHEEL_STATUS_PREFIX} exhausted" when no meaningful improvement is left, or "${FLYWHEEL_STATUS_PREFIX} blocked: <reason>" when you need the user.`,
    "</flywheel-session>",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildContinuationPrompt(input: {
  readonly iteration: number;
  readonly remainingMinutes: number | null;
  readonly note: string | null;
  readonly consult?: boolean;
  readonly ciLevel?: FlywheelCiLevel;
}) {
  const ci = input.ciLevel ?? "manual";
  const time =
    input.remainingMinutes === null
      ? "No time limit: continue until the objective is done and verified."
      : `About ${Math.max(1, Math.round(input.remainingMinutes))} min remain.`;
  return [
    `<flywheel-iteration n="${input.iteration}">`,
    `Flywheel iteration ${input.iteration}. ${time}`,
    input.consult
      ? "Consult mode is still on: read-only. Propose changes as diffs or steps; do not edit files."
      : ci === "manual"
        ? ""
        : `Commit cadence: ${CI_REMINDER[ci]}`,
    input.consult ? withoutCadenceChange(input.note) : input.note,
    "Check on any delegated tasks first, then pick the most valuable next step. Keep logging Decision/Why lines and end with your FLYWHEEL status line.",
    "</flywheel-iteration>",
  ]
    .filter(Boolean)
    .join("\n");
}

const LEAD_STATUS_LINE =
  /^\W*FLYWHEEL[*_`]*\s*:[*_`]*\s*(continue|complete|blocked|exhausted)\b[*_]*(?:\s*[:—–-]\s*|\s+|$)(.*)$/i;

export function parseLeadStatus(
  text: string,
): { readonly status: FlywheelLeadStatus; readonly detail: string | null } | null {
  const lines = text.trim().split(/\r?\n/).reverse();
  for (const line of lines.slice(0, 6)) {
    // Tolerates markdown around the marker ("**FLYWHEEL:** complete") but keeps the detail's
    // own leading punctuation, such as a backticked name.
    const match = LEAD_STATUS_LINE.exec(line.trim());
    if (match) {
      const detail = (match[2] ?? "").replace(/[*_]+$/, "").trim();
      return {
        status: match[1]!.toLowerCase() as FlywheelLeadStatus,
        detail: detail || null,
      };
    }
  }
  return null;
}

/** The reply without its closing status line, for display. The autopilot still parses the original. */
export function stripLeadStatusLine(text: string): string {
  const trimmed = text.trimEnd();
  const cut = trimmed.lastIndexOf("\n");
  if (!LEAD_STATUS_LINE.test(trimmed.slice(cut + 1).trim())) return text;
  return cut < 0 ? "" : trimmed.slice(0, cut).trimEnd();
}

export interface FlywheelDecision {
  readonly what: string;
  readonly why: string | null;
}

export function parseDecisions(text: string): FlywheelDecision[] {
  const decisions: FlywheelDecision[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^[\s>*\-•\d.]+/, "").replace(/\*\*|`/g, "");
    const match = /^Decision\s*:\s*(.+)$/i.exec(line.trim());
    if (!match) continue;
    const [what, why] = match[1]!.split(/\s*(?:[—–|.;]|-{1,2})\s*Why\s*:\s*/i);
    if (what?.trim()) decisions.push({ what: what.trim(), why: why?.trim() || null });
  }
  return decisions;
}

export interface FlywheelRunMessage {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly streaming: boolean;
}

export interface FlywheelLoggedDecision extends FlywheelDecision {
  readonly iteration: number;
  readonly messageId: string;
}

const decisionsByMessage = new WeakMap<FlywheelRunMessage, FlywheelDecision[]>();

/**
 * Every decision the lead logged in this run, oldest first, read from its finished replies so the
 * panel shows them as soon as a reply lands rather than when the autopilot next acts. The
 * iteration is 1 plus the Flywheel iteration prompts sent before the reply.
 */
export function collectRunDecisions(
  messages: readonly FlywheelRunMessage[],
  startMessageId: string | undefined,
): FlywheelLoggedDecision[] {
  const start =
    startMessageId === undefined ? -1 : messages.findIndex((m) => m.id === startMessageId);
  if (start < 0) return [];
  const decisions: FlywheelLoggedDecision[] = [];
  let iteration = 1;
  for (const message of messages.slice(start + 1)) {
    if (message.role === "user" && message.text.includes("<flywheel-iteration")) iteration += 1;
    if (message.role !== "assistant" || message.streaming) continue;
    let parsed = decisionsByMessage.get(message);
    if (parsed === undefined) {
      parsed = parseDecisions(message.text);
      decisionsByMessage.set(message, parsed);
    }
    for (const decision of parsed)
      decisions.push({ ...decision, iteration, messageId: message.id });
  }
  return decisions;
}

/** The user's text without the contract, for showing a run's objective. */
export function stripFlywheelMarkup(text: string) {
  return text
    .replace(/<flywheel-session>[\s\S]*?<\/flywheel-session>/g, "")
    .replace(/<flywheel-iteration[\s\S]*?<\/flywheel-iteration>/g, "")
    .trim();
}

// Reserve routing: decide what the lead runs on next, from live remaining percentages.

export interface QuotaReading {
  /** Remaining percent per window kind; null when the provider reports nothing for it. */
  readonly session: number | null;
  readonly weekly: number | null;
  /** When the tightest window of each kind resets, in epoch ms; null when unreported. */
  readonly sessionResetsAt?: number | null;
  readonly weeklyResetsAt?: number | null;
  /** True when no usable reading exists (unsupported, failed probe, not granted). */
  readonly unknown: boolean;
}

export type ReserveDecision =
  | { readonly kind: "keep"; readonly lowEffort: boolean }
  | { readonly kind: "switch"; readonly to: ModelSelection; readonly reason: string }
  | { readonly kind: "ask"; readonly to: ModelSelection; readonly reason: string }
  | { readonly kind: "pause"; readonly reason: string };

/** A rough cost tier from a model's name: 0 small, 1 standard, 2 flagship. */
export function modelTier(name: string): 0 | 1 | 2 {
  const lower = name.toLowerCase().replaceAll("_", "-");
  if (/\b(haiku|mini|nano|flash|lite|luna|small|carbon|hydrogen|spark)\b/.test(lower)) return 0;
  if (/\b(opus|max|ultra|pro|astra|o3|neon)\b/.test(lower)) return 2;
  return 1;
}

/**
 * The model on another provider closest in tier to the lead, cheaper first on a tie, so a
 * reserve switch does not jump from a small model to a flagship.
 */
export function pickSimilarModel<
  M extends {
    readonly slug: string;
    readonly name: string;
    readonly isDefault?: boolean | undefined;
  },
>(models: readonly M[], leadTier: 0 | 1 | 2): M | undefined {
  const rank = (model: M) => {
    const tier = modelTier(model.name);
    return Math.abs(tier - leadTier) * 4 + (tier > leadTier ? 2 : 0) + (model.isDefault ? 0 : 1);
  };
  return models.reduce<M | undefined>(
    (best, model) => (best === undefined || rank(model) < rank(best) ? model : best),
    undefined,
  );
}

export function belowReserve(reading: QuotaReading, reserves: FlywheelReserves) {
  if (reading.session !== null && reading.session <= reserves.sessionPercent) return "session";
  if (reading.weekly !== null && reading.weekly <= reserves.weeklyPercent) return "weekly";
  return null;
}

export function nearReserve(reading: QuotaReading, reserves: FlywheelReserves) {
  return (
    (reading.session !== null && reading.session - reserves.sessionPercent <= 5) ||
    (reading.weekly !== null && reading.weekly - reserves.weeklyPercent <= 5)
  );
}

export function decideReserveRoute(input: {
  readonly current: ModelSelection;
  readonly candidates: readonly ModelSelection[];
  readonly reserves: FlywheelReserves;
  readonly read: (selection: ModelSelection) => QuotaReading;
  readonly label: (selection: ModelSelection) => string;
  /** Explicitly approved fallbacks may move to a provider that reports no usage. */
  readonly held?: boolean;
  readonly limited?: boolean;
  readonly allowUnknown?: boolean;
}): ReserveDecision {
  const reading = input.read(input.current);
  const window = belowReserve(reading, input.reserves);
  if (window === null && !input.limited && !input.held) {
    return {
      kind: "keep",
      lowEffort: input.reserves.reduceEffort && nearReserve(reading, input.reserves),
    };
  }
  const left = window === "session" ? reading.session : reading.weekly;
  const floor = window === "session" ? input.reserves.sessionPercent : input.reserves.weeklyPercent;
  const reason = input.limited
    ? `${input.label(input.current)} reported a usage limit.`
    : input.held
      ? `${input.label(input.current)} reached its five-hour reserve. Waiting for quota to recover before reusing this provider.`
      : `${input.label(input.current)} has ${Math.round(left ?? 0)}% left in its ${window === "session" ? "5-hour" : "weekly"} window; the reserve is ${floor}%.`;
  const next = input.candidates.find(
    (candidate) =>
      candidate.instanceId !== input.current.instanceId &&
      belowReserve(input.read(candidate), input.reserves) === null &&
      (input.allowUnknown === true || !input.read(candidate).unknown),
  );
  if (input.reserves.onReserve === "pause" || next === undefined) {
    return {
      kind: "pause",
      reason:
        next === undefined
          ? `${reason} No approved model has room.`
          : `${reason} You chose to pause.`,
    };
  }
  return input.reserves.onReserve === "ask"
    ? { kind: "ask", to: next, reason }
    : { kind: "switch", to: next, reason };
}

// Usage balancing for the lead: it moves rarely, because the next model re-reads a summary of the
// run instead of its own context. Subagents are routed per strength in flywheelRouting.

/** Points the lead must gain before it hands off; high because a switch costs context. */
export const LEAD_BALANCE_GAIN = 25;
/** Iterations between lead switches. */
export const LEAD_SWITCH_COOLDOWN = 3;
const RESETS_SOON_MS = 30 * 60_000;
/** Within this many points, the window that resets sooner is used first. */
export const RESET_TIE_POINTS = 5;

export interface Headroom {
  /** Remaining percent above the reserve in the tighter window; negative when below it. */
  readonly points: number;
  readonly resetsAt: number | null;
}

export function headroom(reading: QuotaReading, reserves: FlywheelReserves): Headroom | null {
  const windows: Headroom[] = [];
  if (reading.session !== null)
    windows.push({
      points: reading.session - reserves.sessionPercent,
      resetsAt: reading.sessionResetsAt ?? null,
    });
  if (reading.weekly !== null)
    windows.push({
      points: reading.weekly - reserves.weeklyPercent,
      resetsAt: reading.weeklyResetsAt ?? null,
    });
  return windows.reduce<Headroom | null>(
    (tightest, window) =>
      tightest === null || window.points < tightest.points ? window : tightest,
    null,
  );
}

const resetOrder = (room: Headroom) => room.resetsAt ?? Number.MAX_SAFE_INTEGER;

export function sameSelection(a: ModelSelection, b: ModelSelection) {
  return a.instanceId === b.instanceId && a.model === b.model;
}

/** Also compares options, so a reasoning change in the composer reaches a paused session. */
export function sameLead(a: ModelSelection, b: ModelSelection) {
  return sameSelection(a, b) && JSON.stringify(a.options ?? []) === JSON.stringify(b.options ?? []);
}

/**
 * The candidate with clearly more room than `current`, or null to stay. Providers that report no
 * usage are never chosen and never moved away from: using them is the user's call.
 */
export function pickBalanced(input: {
  readonly providerRouting?: FlywheelConfig["providerRouting"];
  readonly current: ModelSelection;
  readonly candidates: readonly ModelSelection[];
  readonly reserves: FlywheelReserves;
  readonly read: (selection: ModelSelection) => QuotaReading;
  readonly minGain: number;
  readonly now: number;
}): { readonly selection: ModelSelection; readonly from: Headroom; readonly to: Headroom } | null {
  const from = headroom(input.read(input.current), input.reserves);
  if (from === null) return null;
  // A window about to reset refills on its own, unless it is already below its reserve.
  if (from.points > 0 && from.resetsAt !== null && from.resetsAt - input.now <= RESETS_SOON_MS)
    return null;
  const needed = from.points <= 0 ? 1 : input.minGain;
  const best = input.candidates
    .filter(
      (candidate) =>
        candidate.instanceId !== input.current.instanceId &&
        primaryProvider(input.providerRouting?.[candidate.instanceId]),
    )
    .flatMap((selection) => {
      const room = headroom(input.read(selection), input.reserves);
      return room !== null && room.points > 0 && room.points - from.points >= needed
        ? [
            {
              selection,
              room,
              score: room.points + preferenceBonus(input.providerRouting?.[selection.instanceId]),
            },
          ]
        : [];
    })
    .sort((a, b) =>
      Math.abs(a.score - b.score) <= RESET_TIE_POINTS
        ? resetOrder(a.room) - resetOrder(b.room) || b.score - a.score
        : b.score - a.score,
    )[0];
  return best === undefined ? null : { selection: best.selection, from, to: best.room };
}

export function iterationMessages<
  M extends {
    role: string;
    createdBy: string;
    idleCompaction?: string | undefined;
    runId?: string | null | undefined;
    id: string;
    streaming: boolean;
  },
>(messages: readonly M[], anchor: number, handled: readonly string[], failedRunId?: string) {
  const replies: M[] = [];
  if (anchor >= 0) {
    for (const message of messages.slice(anchor + 1)) {
      if (message.role === "user" && message.createdBy === "user" && !message.idleCompaction) {
        // A steer belongs to the failed attempt. A separate human turn still pauses automation.
        if (failedRunId && message.runId === failedRunId) continue;
        return { interruptedByUser: true, replies };
      }
      if (message.role === "assistant" && !message.streaming && !handled.includes(message.id))
        replies.push(message);
    }
  }
  return { interruptedByUser: false, replies };
}
