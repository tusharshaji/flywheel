import type {
  ModelSelection,
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { collectProviderUsageLimits, remainingPercent } from "@t3tools/shared/usageLimits";

import type { ProviderInstanceEntry } from "../providerInstances";
import { modelTier, pickSimilarModel, type QuotaReading } from "./flywheelModel";

function tightest(windows: readonly ServerProviderUsageWindow[], kind: "session" | "weekly") {
  return windows
    .filter((window) => window.kind === kind)
    .reduce<ServerProviderUsageWindow | undefined>(
      (low, window) =>
        low === undefined || remainingPercent(window) < remainingPercent(low) ? window : low,
      undefined,
    );
}

function resetOf(window: ServerProviderUsageWindow | undefined) {
  const at = window?.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
  return Number.isFinite(at) ? at : null;
}

/** The tightest five-hour and weekly balances T3 already tracks for this provider and model. */
export function readQuota(
  selection: ModelSelection,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now = Date.now(),
): QuotaReading {
  const report = collectProviderUsageLimits(
    selection.instanceId,
    providers,
    sources,
    now,
    selection.model,
  );
  // A window past its reset no longer limits anything, and a model-scoped one only its models.
  const windows = (report?.accounts ?? [])
    .flatMap((account) =>
      account.limits.unavailable || account.limits.needsUsageAccess ? [] : account.limits.windows,
    )
    .filter(
      (window) =>
        (window.resetsAt === undefined || Date.parse(window.resetsAt) > now) &&
        (window.modelIds === undefined || window.modelIds.includes(selection.model)),
    );
  const session = tightest(windows, "session");
  const weekly = tightest(windows, "weekly");
  return {
    session: session ? remainingPercent(session) : null,
    weekly: weekly ? remainingPercent(weekly) : null,
    sessionResetsAt: resetOf(session),
    weeklyResetsAt: resetOf(weekly),
    unknown: session === undefined && weekly === undefined,
  };
}

export function selectionTier(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  selection: ModelSelection,
) {
  const model = entries
    .find((entry) => entry.instanceId === selection.instanceId)
    ?.models.find((candidate) => candidate.slug === selection.model);
  return modelTier(model?.name ?? selection.model);
}

export function isRunnable(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  selection: ModelSelection,
) {
  return entries.some(
    (entry) => entry.instanceId === selection.instanceId && entry.enabled && entry.isAvailable,
  );
}

/**
 * Each ready provider's model closest in tier to `lead`. With `noUpgrade`, providers with only
 * bigger models are left out, so balancing never moves work to a stronger, costlier model.
 */
export function similarTierCandidates(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  lead: ModelSelection,
  noUpgrade = false,
): ModelSelection[] {
  const leadTier = selectionTier(entries, lead);
  return entries
    .filter((entry) => entry.enabled && entry.isAvailable)
    .flatMap((entry) => {
      if (entry.instanceId === lead.instanceId) return [lead];
      const model = pickSimilarModel(
        entry.models.filter(
          (candidate) =>
            !candidate.isCustom &&
            !candidate.isLegacy &&
            (!noUpgrade || modelTier(candidate.name) <= leadTier),
        ),
        leadTier,
      );
      return model ? [{ instanceId: entry.instanceId, model: model.slug } as ModelSelection] : [];
    });
}
