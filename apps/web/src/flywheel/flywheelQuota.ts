import type { ModelSelection, ServerProvider, UsageLimitSourceSnapshots } from "@t3tools/contracts";
import { collectProviderUsageLimits, remainingPercent } from "@t3tools/shared/usageLimits";

import type { QuotaReading } from "./flywheelModel";

const minOrNull = (values: readonly number[]) => (values.length ? Math.min(...values) : null);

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
  const session = minOrNull(
    windows.filter((window) => window.kind === "session").map(remainingPercent),
  );
  const weekly = minOrNull(
    windows.filter((window) => window.kind === "weekly").map(remainingPercent),
  );
  return { session, weekly, unknown: session === null && weekly === null };
}
