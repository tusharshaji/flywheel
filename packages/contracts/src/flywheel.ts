import * as S from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { CommandId, EnvironmentId, ThreadId, NonNegativeInt } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

const Profile = S.Literals([
  "auto",
  "frontend",
  "backend",
  "fullStack",
  "debugging",
  "review",
  "writing",
  "research",
]);
const Mode = S.Literals(["build", "consult"]);
const strings = S.Array(S.String);
const picks = S.Array(
  S.Struct({ selection: ModelSelection, label: S.String, effort: S.NullOr(S.String) }),
);
const optionalTime = S.optionalKey(S.NullOr(S.Number));
const Routing = S.Literals(["prefer", "normal", "fallback", "off"]);
const isRouting = S.is(Routing);
const ProviderRouting = S.String.pipe(
  S.decodeTo(
    Routing,
    SchemaTransformation.transform({
      decode: (value) => (isRouting(value) ? value : "normal"),
      encode: (value) => value,
    }),
  ),
);
const CiLevel = S.Literals(["manual", "endOfRun", "milestones", "everyIteration"]);
const isCiLevel = S.is(CiLevel);
const TolerantCiLevel = S.String.pipe(
  S.decodeTo(
    CiLevel,
    SchemaTransformation.transform({
      decode: (value) => (isCiLevel(value) ? value : "manual"),
      encode: (value) => value,
    }),
  ),
);
const Duration = S.Union([
  S.Struct({ kind: S.Literal("untilFinished") }),
  S.Struct({ kind: S.Literal("minutes"), minutes: S.Number }),
]);
const Config = S.Struct({
  version: S.Literal(1),
  profile: Profile,
  tasks: S.Record(S.String, strings),
  duration: Duration,
  maxIterations: NonNegativeInt,
  maxQuotaSpend: S.optionalKey(NonNegativeInt),
  verificationCommand: S.optionalKey(S.String.check(S.isMaxLength(4096))),
  subagents: S.Union([
    S.Struct({ mode: S.Literal("none") }),
    S.Struct({ mode: S.Literal("asNeeded") }),
    S.Struct({ mode: S.Literal("limit"), max: NonNegativeInt, concurrent: NonNegativeInt }),
  ]),
  branchPerSubagent: S.Boolean,
  autonomy: Mode,
  roles: S.Array(
    S.Struct({
      id: S.String,
      name: S.String,
      mission: S.String,
      builtIn: S.Boolean,
      enabled: S.Boolean,
      model: S.NullOr(ModelSelection),
    }),
  ),
  reserves: S.Struct({
    sessionPercent: S.Number,
    weeklyPercent: S.Number,
    onReserve: S.Literals(["switch", "ask", "pause"]),
    reduceEffort: S.Boolean,
  }),
  fallbacks: S.Array(ModelSelection),
  balanceUsage: S.Boolean,
  providerRouting: S.optionalKey(S.Record(S.String, ProviderRouting)),
  tierOverrides: S.optionalKey(
    S.Record(S.String, S.Struct({ model: S.NullOr(ModelSelection), effort: S.NullOr(S.String) })),
  ),
  autoResume: S.optionalKey(S.Boolean),
  crossProviderReview: S.optionalKey(S.Boolean),
  ciLevel: S.optionalKey(TolerantCiLevel),
});
export const FlywheelPreset = S.Struct({
  id: S.String,
  name: S.String,
  builtIn: S.Boolean,
  settings: S.Struct({
    duration: Duration,
    maxIterations: NonNegativeInt,
    autonomy: Mode,
    ciLevel: TolerantCiLevel,
    balanceUsage: S.optionalKey(S.Boolean),
  }),
});
export type FlywheelPreset = typeof FlywheelPreset.Type;
/** Per-environment defaults for new sessions; `presets` holds custom presets only. */
export const FlywheelPreferences = S.Struct({
  schemaVersion: S.Literal(1),
  config: Config,
  presets: S.Array(FlywheelPreset),
  updatedAt: S.Number,
  imported: S.optionalKey(S.Boolean),
});
export type FlywheelPreferences = typeof FlywheelPreferences.Type;
export const FlywheelPreferencesSetInput = S.Struct({ preferences: FlywheelPreferences });
export type FlywheelPreferencesSetInput = typeof FlywheelPreferencesSetInput.Type;
const Balance = S.Struct({
  start: S.NullOr(S.Number),
  end: S.NullOr(S.Number),
  spent: S.Number,
  resetAt: S.NullOr(S.Number),
});
export const FlywheelSummary = S.Struct({
  completed: NonNegativeInt,
  subagents: NonNegativeInt,
  models: strings,
  checksPassed: NonNegativeInt,
  checksFailed: NonNegativeInt,
  pullRequests: strings,
  quota: S.Record(S.String, S.Struct({ session: Balance, weekly: Balance })),
});
export type FlywheelSummary = typeof FlywheelSummary.Type;
export const FlywheelSession = S.Struct({
  schemaVersion: S.optionalKey(S.Literal(1)),
  summary: S.optionalKey(FlywheelSummary),
  config: S.optionalKey(Config),
  buildRuntimeMode: S.optionalKey(RuntimeMode),
  reserveHolds: S.optionalKey(
    S.Array(S.Struct({ ...ModelSelection.to.fields, resetsAt: optionalTime })),
  ),
  reserveRunId: S.optionalKey(S.NullOr(S.String)),
  limitedProviders: S.optionalKey(S.Record(S.String, S.NullOr(S.Number))),
  quotaWait: S.optionalKey(S.Boolean),
  gateFailures: S.optionalKey(NonNegativeInt),
  threadKey: S.String,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  objective: S.String,
  profile: Profile,
  startedAt: S.Number,
  startMessageId: S.optionalKey(S.String),
  deadlineAt: S.NullOr(S.Number),
  pausedAt: optionalTime,
  pausedMs: S.optionalKey(S.Number),
  endedAt: optionalTime,
  maxIterations: NonNegativeInt,
  iteration: NonNegativeInt,
  autonomy: S.optionalKey(Mode),
  sentAutonomy: S.optionalKey(Mode),
  status: S.Literals(["running", "paused", "awaitingApproval", "ended"]),
  statusDetail: S.NullOr(S.String),
  lead: ModelSelection,
  originalLead: ModelSelection,
  pendingSwitch: S.NullOr(ModelSelection),
  handoffTo: S.optionalKey(S.NullOr(ModelSelection)),
  leadSwitchIteration: S.optionalKey(NonNegativeInt),
  subagentModels: S.optionalKey(
    S.NullOr(S.Struct({ light: picks, standard: picks, strong: picks })),
  ),
  teamBrief: S.optionalKey(S.NullOr(S.String)),
  lowEffort: S.Boolean,
  pendingNote: S.optionalKey(S.NullOr(S.String)),
  resumeRequested: S.optionalKey(S.Boolean),
  handledMessageIds: strings,
  checks: S.optionalKey(
    S.Array(
      S.Struct({
        id: S.String,
        name: S.String,
        fingerprint: S.optionalKey(S.String),
        scope: S.optionalKey(S.String),
        result: S.Literals(["passed", "failed", "unknown", "stale"]),
      }),
    ),
  ),
  awaitingAcceptance: S.optionalKey(S.Boolean),
  missingStatuses: S.optionalKey(NonNegativeInt),
  failureStreaks: S.optionalKey(S.Array(S.Struct({ id: S.String, count: NonNegativeInt }))),
  events: S.Array(
    S.Struct({
      at: S.Number,
      iteration: NonNegativeInt,
      title: S.String,
      detail: S.NullOr(S.String),
    }),
  ),
  decisions: S.Array(
    S.Struct({ at: S.Number, iteration: NonNegativeInt, what: S.String, why: S.NullOr(S.String) }),
  ),
  panelOpen: S.Boolean,
  detailsCollapsed: S.optionalKey(S.Boolean),
  iterationCheckpoints: S.optionalKey(S.Record(S.String, S.String)),
  pendingRevert: S.optionalKey(
    S.NullOr(S.Struct({ iteration: NonNegativeInt, requestId: CommandId })),
  ),
});
export type FlywheelSession = typeof FlywheelSession.Type;
export function flywheelStatusLabel(run: FlywheelSession | undefined) {
  if (!run || run.status === "ended") return null;
  const icon = run.status === "running" ? "▶" : run.status === "awaitingApproval" ? "?" : "Ⅱ";
  return `Flywheel · ${icon} ${run.iteration}${run.maxIterations > 0 ? " / " + run.maxIterations : ""}`;
}
export const FlywheelAction = S.Union([
  S.Struct({ type: S.Literals(["start", "import"]), run: FlywheelSession }),
  S.Struct({
    type: S.Literals(["pause", "resume", "stop", "clear", "approve", "decline", "discard"]),
  }),
  S.Struct({ type: S.Literal("mode"), mode: Mode }),
  S.Struct({ type: S.Literal("lead"), lead: ModelSelection }),
  S.Struct({ type: S.Literal("configure"), config: Config }),
  S.Struct({ type: S.Literal("dismiss"), id: S.String }),
  S.Struct({ type: S.Literal("revert"), iteration: NonNegativeInt }),
  S.Struct({ type: S.Literal("edit"), objective: S.String, instructions: S.String }),
  S.Struct({
    type: S.Literal("accept"),
    objective: S.String,
    iteration: NonNegativeInt,
    approved: strings,
  }),
]);
export type FlywheelAction = typeof FlywheelAction.Type;
export const FlywheelMutation = S.Struct({
  threadId: ThreadId,
  startedAt: S.Number,
  action: FlywheelAction,
});
export type FlywheelMutation = typeof FlywheelMutation.Type;
export class FlywheelError extends S.TaggedError<FlywheelError>()("FlywheelError", {
  message: S.String,
}) {}
