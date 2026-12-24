import * as DateTime from "effect/DateTime";
import type {
  ModelSelection,
  FlywheelSession,
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  collectProviderUsageLimits,
  instanceHubs,
  remainingPercent,
} from "@t3tools/shared/usageLimits";

import type { ProviderInstanceEntry } from "./providers.ts";
import { modelTier, pickSimilarModel, type QuotaReading } from "./flywheelModel.ts";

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

/**
 * The usage accounts this instance spends. The report lists every login of the driver, so a second
 * account of a provider would otherwise show the first one's balance. Behind a hub, its pool counts.
 */
export function instanceUsageAccounts(
  instanceId: ModelSelection["instanceId"],
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
  model: string | null = null,
) {
  const accounts =
    collectProviderUsageLimits(instanceId, providers, sources, now, model)?.accounts ?? [];
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  if (!provider || instanceHubs(provider, sources).length > 0) return accounts;
  const email = provider.auth.email?.trim().toLowerCase();
  // The report keeps one instance per login, so a twin instance of the same login may stand in.
  return accounts.filter(
    (account) =>
      account.instanceId === instanceId ||
      (email !== undefined && account.email?.trim().toLowerCase() === email),
  );
}

/** The tightest five-hour and weekly balances T3 already tracks for this provider and model. */
export function readQuota(
  selection: ModelSelection,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): QuotaReading {
  // A window past its reset no longer limits anything, and a model-scoped one only its models.
  const windows = instanceUsageAccounts(
    selection.instanceId,
    providers,
    sources,
    now,
    selection.model,
  )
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

type ReserveHolds = NonNullable<FlywheelSession["reserveHolds"]>;

// Keep the original model for model-scoped meters. A missing or expired reading
// cannot prove that the provider has refilled.
export function reserveHolds(
  previous: ReserveHolds,
  candidates: readonly ModelSelection[],
  floor: number,
  read: (selection: ModelSelection) => QuotaReading,
): ReserveHolds {
  const held = previous.filter((selection) => {
    const { session, sessionResetsAt } = read(selection);
    if (session === null) return true;
    const rolled =
      selection.resetsAt != null && sessionResetsAt != null && sessionResetsAt > selection.resetsAt;
    return session < Math.min(100, floor + 10) && !(rolled && session > floor);
  });
  for (const candidate of candidates) {
    if (held.some((entry) => entry.instanceId === candidate.instanceId)) continue;
    const { session, sessionResetsAt } = read(candidate);
    if (session !== null && session <= floor && session < 100)
      held.push({ ...candidate, resetsAt: sessionResetsAt ?? null });
  }
  return held;
}

export function providerHeld(
  holds: readonly ModelSelection[],
  instanceId: ModelSelection["instanceId"],
  _providers?: readonly ServerProvider[],
) {
  return holds.some((entry) => entry.instanceId === instanceId);
}
