import { readQuota } from "./flywheelQuota.ts";
import type {
  ModelSelection,
  ServerProviderModel,
  ServerProvider,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";

import type { ProviderInstanceEntry } from "./providers.ts";
import {
  belowReserve,
  headroom,
  nearReserve,
  pickSimilarModel,
  preferenceBonus,
  primaryProvider,
  RESET_TIE_POINTS,
  STRENGTHS,
  type FlywheelConfig,
  type FlywheelReserves,
  type FlywheelStrength,
  type Headroom,
  type QuotaReading,
  type TeamModels,
} from "./flywheelModel.ts";

// Subagent routing: the lead asks for a strength per task, and Flywheel names the model for each
// strength from every ready provider, by room left above the reserves.

const STRENGTH_TIER: Record<FlywheelStrength, 0 | 1 | 2> = { light: 0, standard: 1, strong: 2 };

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
function reasoningOption(
  model: ServerProviderModel,
  level: string | ModelSelection,
  lower: boolean,
  override?: string | null,
) {
  const descriptor = model.capabilities?.optionDescriptors?.find(
    (option) =>
      option.type === "select" && (option.role === "reasoning" || REASONING_IDS.has(option.id)),
  );
  if (descriptor?.type !== "select" || descriptor.options.length === 0) return null;
  if (override && descriptor.options.some((choice) => choice.id === override)) {
    if (!lower || !LEVELS.includes(override)) return { id: descriptor.id, value: override };
    level = override;
  }
  const known = descriptor.options.filter((choice) => LEVELS.includes(choice.id));
  if (known.length === 0) return null;
  const requested =
    typeof level === "string"
      ? level
      : (level.options?.find((option) => option.id === descriptor.id)?.value ??
        descriptor.currentValue ??
        descriptor.options.find((option) => option.isDefault)?.id);
  if (typeof requested !== "string" || !LEVELS.includes(requested)) return null;
  const target = LEVELS.indexOf(requested);
  if (lower) {
    const below = known
      .filter((choice) => LEVELS.indexOf(choice.id) < target)
      .sort((a, b) => LEVELS.indexOf(b.id) - LEVELS.indexOf(a.id))[0];
    if (below) return { id: descriptor.id, value: below.id };
    if (typeof level !== "string") return null;
  }
  const choice = known.reduce((best, candidate) =>
    Math.abs(LEVELS.indexOf(candidate.id) - target) < Math.abs(LEVELS.indexOf(best.id) - target)
      ? candidate
      : best,
  );
  return { id: descriptor.id, value: choice.id };
}

// Keep the user's choice intact so quota recovery restores it on the next turn.
export function leadForTurn(
  lead: ModelSelection,
  entries: readonly ProviderInstanceEntry[],
  conserve: boolean,
): ModelSelection {
  if (!conserve) return lead;
  const model = entries
    .find((entry) => entry.instanceId === lead.instanceId)
    ?.models.find((candidate) => candidate.slug === lead.model);
  const option = model && reasoningOption(model, lead, true);
  if (!option) return lead;
  return {
    ...lead,
    options: [...(lead.options ?? []).filter((value) => value.id !== option.id), option],
  };
}

function levelFor(strength: FlywheelStrength) {
  return strength === "light" ? "low" : strength === "standard" ? "medium" : "high";
}

const order = (room: Headroom | null) => room?.resetsAt ?? Number.MAX_SAFE_INTEGER;

/**
 * For each strength, each ready provider's closest model, best first: room above the reserves (a near
 * tie goes to the window that resets sooner), then providers that report no usage.
 * With `onlyInstance`, automatic picks stay on that provider (balancing is off).
 */
export function routeByStrength(input: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly reserves: FlywheelReserves;
  readonly read: (selection: ModelSelection) => QuotaReading;
  readonly onlyInstance?: ModelSelection["instanceId"];
  readonly providerRouting?: FlywheelConfig["providerRouting"];
  readonly tierOverrides?: FlywheelConfig["tierOverrides"];
}): StrengthRouting {
  const ready = input.entries.filter(
    (entry) =>
      entry.enabled &&
      entry.isAvailable &&
      (input.onlyInstance === undefined
        ? primaryProvider(input.providerRouting?.[entry.instanceId])
        : entry.instanceId === input.onlyInstance),
  );
  const route = (strength: FlywheelStrength): StrengthPick[] => {
    const tier = STRENGTH_TIER[strength];
    const override = input.tierOverrides?.[strength];
    const pin = override?.model;
    const pick = (
      base: ModelSelection,
      model: ServerProviderModel,
      effort?: string | null,
    ): StrengthPick | null => {
      const reading = input.read(base);
      if (belowReserve(reading, input.reserves)) return null;
      const room = reading.unknown ? null : headroom(reading, input.reserves);
      const tight = input.reserves.reduceEffort && nearReserve(reading, input.reserves);
      const option = reasoningOption(model, levelFor(strength), tight, effort);
      const selection =
        option === null
          ? base
          : {
              ...base,
              options: [...(base.options ?? []).filter((value) => value.id !== option.id), option],
            };
      return { selection, effort: option?.value ?? null, room };
    };
    const pinnedModel =
      pin &&
      ready
        .find((entry) => entry.instanceId === pin.instanceId)
        ?.models.find((model) => model.slug === pin.model);
    const pinned = pin && pinnedModel ? pick(pin, pinnedModel, override?.effort) : null;
    const picks = ready.flatMap((entry) => {
      if (entry.instanceId === pinned?.selection.instanceId) return [];
      const model = pickSimilarModel(
        entry.models.filter((candidate) => !candidate.isLegacy && !candidate.isCustom),
        tier,
      );
      if (!model) return [];
      const candidate = pick(
        { instanceId: entry.instanceId, model: model.slug },
        model,
        pin ? null : override?.effort,
      );
      return candidate ? [candidate] : [];
    });
    const bonus = (candidate: StrengthPick) =>
      preferenceBonus(input.providerRouting?.[candidate.selection.instanceId]);
    picks.sort((a, b) => {
      if (a.room === null || b.room === null)
        return Number(a.room === null) - Number(b.room === null);
      const difference = b.room.points + bonus(b) - a.room.points - bonus(a);
      return Math.abs(difference) <= RESET_TIE_POINTS
        ? order(a.room) - order(b.room) || difference
        : difference;
    });
    return pinned ? [pinned, ...picks] : picks;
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

export function describeSelection(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  selection: ModelSelection,
) {
  const entry = entries.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = entry?.models.find((candidate) => candidate.slug === selection.model);
  return {
    modelLabel: model?.name ?? selection.model,
    providerLabel: entry?.displayName ?? String(selection.instanceId),
  };
}

/**
 * Subagent models by strength, from every ready provider, or only the lead's provider when
 * balancing is off. Null when the session uses no subagents.
 */
export function routeSubagents(input: {
  readonly config: FlywheelConfig;
  readonly lead: ModelSelection;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly now: number;
}): StrengthRouting | null {
  if (input.config.subagents.mode === "none") return null;
  return routeByStrength({
    entries: input.entries,
    reserves: input.config.reserves,
    providerRouting: input.config.providerRouting,
    tierOverrides: input.config.tierOverrides,
    read: (selection) => readQuota(selection, input.providers, input.sources, input.now),
    ...(input.config.balanceUsage ? {} : { onlyInstance: input.lead.instanceId }),
  });
}
