import type { ModelSelection, ServerProviderModel } from "@t3tools/contracts";

import type { ProviderInstanceEntry } from "../providerInstances";
import {
  headroom,
  modelTier,
  RESET_TIE_POINTS,
  STRENGTHS,
  type FlywheelReserves,
  type FlywheelStrength,
  type Headroom,
  type QuotaReading,
  type TeamModels,
} from "./flywheelModel";

// Subagent routing: the lead asks for a strength per task, and Flywheel names the model for each
// strength from every ready provider, by room left above the reserves.

const STRENGTH_TIER: Record<FlywheelStrength, 0 | 1 | 2> = { light: 0, standard: 1, strong: 2 };
/** Under this many points above a reserve, a pick runs one reasoning level lower. */
const TIGHT_POINTS = 15;

export interface StrengthPick {
  readonly selection: ModelSelection;
  /** The reasoning level set on the selection, or null when the model has no such option. */
  readonly effort: string | null;
  /** Null when the provider reports no usage. */
  readonly room: Headroom | null;
}

export type StrengthRouting = Readonly<Record<FlywheelStrength, readonly StrengthPick[]>>;

const REASONING_IDS = new Set(["reasoningEffort", "effort", "thought_level", "reasoning"]);
const LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"];

/** The model's reasoning choice nearest `level`, stepped down `lower` levels. */
function reasoningOption(model: ServerProviderModel, level: string, lower: number) {
  const descriptor = model.capabilities?.optionDescriptors?.find(
    (option) =>
      option.type === "select" && (option.role === "reasoning" || REASONING_IDS.has(option.id)),
  );
  if (descriptor?.type !== "select" || descriptor.options.length === 0) return null;
  const known = descriptor.options.filter((choice) => LEVELS.includes(choice.id));
  if (known.length === 0) return null;
  const target = LEVELS.indexOf(level) - lower;
  const choice = known.reduce((best, candidate) =>
    Math.abs(LEVELS.indexOf(candidate.id) - target) < Math.abs(LEVELS.indexOf(best.id) - target)
      ? candidate
      : best,
  );
  return { id: descriptor.id, value: choice.id };
}

function levelFor(strength: FlywheelStrength) {
  return strength === "light" ? "low" : strength === "standard" ? "medium" : "high";
}

/** The provider's default-first model of this tier, or null when it has none. */
function modelOfTier(entry: ProviderInstanceEntry, tier: 0 | 1 | 2) {
  const models = entry.models.filter(
    (model) => !model.isCustom && !model.isLegacy && modelTier(model.name) === tier,
  );
  return models.find((model) => model.isDefault) ?? models[0] ?? null;
}

const order = (room: Headroom | null) => room?.resetsAt ?? Number.MAX_SAFE_INTEGER;

/**
 * For each strength, the ready models of that tier, best first: room above the reserves (a near
 * tie goes to the window that resets sooner), then providers that report no usage, then ones
 * below a reserve. With `onlyInstance`, routing stays on that provider (balancing is off).
 */
export function routeByStrength(input: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly reserves: FlywheelReserves;
  readonly read: (selection: ModelSelection) => QuotaReading;
  readonly onlyInstance?: ModelSelection["instanceId"];
}): StrengthRouting {
  const ready = input.entries.filter(
    (entry) =>
      entry.enabled &&
      entry.isAvailable &&
      (input.onlyInstance === undefined || entry.instanceId === input.onlyInstance),
  );
  const route = (strength: FlywheelStrength): StrengthPick[] => {
    const tier = STRENGTH_TIER[strength];
    // A strength no provider offers borrows the nearest tier, smaller first.
    const tiers = [tier, tier - 1, tier + 1, tier - 2, tier + 2].filter(
      (candidate): candidate is 0 | 1 | 2 => candidate >= 0 && candidate <= 2,
    );
    for (const wanted of tiers) {
      const picks = ready.flatMap((entry) => {
        const model = modelOfTier(entry, wanted);
        if (model === null) return [];
        const base = { instanceId: entry.instanceId, model: model.slug } as ModelSelection;
        const reading = input.read(base);
        const room = reading.unknown ? null : headroom(reading, input.reserves);
        const tight = room !== null && room.points < TIGHT_POINTS ? 1 : 0;
        const option = reasoningOption(model, levelFor(strength), tight);
        const selection = option === null ? base : { ...base, options: [option] };
        return [{ selection, effort: option?.value ?? null, room } as StrengthPick];
      });
      if (picks.length === 0) continue;
      const rank = (pick: StrengthPick) => (pick.room === null ? 1 : pick.room.points > 0 ? 0 : 2);
      return picks.toSorted((a, b) => {
        const byGroup = rank(a) - rank(b);
        if (byGroup !== 0 || a.room === null || b.room === null) return byGroup;
        return Math.abs(a.room.points - b.room.points) <= RESET_TIE_POINTS
          ? order(a.room) - order(b.room) || b.room.points - a.room.points
          : b.room.points - a.room.points;
      });
    }
    return [];
  };
  return { light: route("light"), standard: route("standard"), strong: route("strong") };
}

/** The routing as the lead sees it: targets and labels, no usage numbers, so it changes rarely. */
export function teamModels(
  routing: StrengthRouting,
  label: (selection: ModelSelection) => string,
): TeamModels {
  const labelled = (strength: FlywheelStrength) =>
    routing[strength].slice(0, 2).map((pick) => ({
      selection: pick.selection,
      label: label(pick.selection),
      effort: pick.effort,
    }));
  return { light: labelled("light"), standard: labelled("standard"), strong: labelled("strong") };
}

/** Each strength's first pick, for the run panel and to log when one changes. */
export function routingHeads(routing: StrengthRouting) {
  return STRENGTHS.flatMap((strength) => {
    const pick = routing[strength][0];
    return pick ? [{ strength, pick }] : [];
  });
}
