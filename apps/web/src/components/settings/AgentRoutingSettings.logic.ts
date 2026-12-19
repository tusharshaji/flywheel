import type { ModelSelection, ProviderInstanceId, ServerProviderModel } from "@t3tools/contracts";
import type {
  FlywheelConfig,
  FlywheelProviderRouting,
} from "@t3tools/shared/flywheel/flywheelModel";

import type { UnifiedSettings } from "@t3tools/contracts/settings";

import { getAppModelOptionsForInstance, type AppModelOption } from "../../modelSelection";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../../providerInstances";

export const ROUTING_PERCENT_LIMITS = { reserve: 90, spend: 100 } as const;

/** Providers the user can route to: enabled and reachable. Nothing else is offered or listed. */
export function connectedEntries(providers: Parameters<typeof deriveProviderInstanceEntries>[0]) {
  return deriveProviderInstanceEntries(providers).filter(
    (entry) => entry.enabled && entry.isAvailable,
  );
}

export function pickerModelOptions(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  settings: UnifiedSettings,
) {
  return new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>(
    entries.map((entry) => [
      entry.instanceId,
      getAppModelOptionsForInstance(settings, entry).filter((option) => !option.isLegacy),
    ]),
  );
}

/** A pin is usable only while its provider is connected and still offers the model. */
export function pinIsAvailable(
  pin: ModelSelection,
  options: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>,
) {
  return options.get(pin.instanceId)?.some((option) => option.slug === pin.model) ?? false;
}

const REASONING_IDS = new Set(["reasoningEffort", "effort", "thought_level", "reasoning"]);

/** The pinned model's reasoning levels, or null when it has none to choose. */
export function reasoningChoices(model: ServerProviderModel | undefined) {
  const descriptor = model?.capabilities?.optionDescriptors?.find(
    (option) =>
      option.type === "select" && (option.role === "reasoning" || REASONING_IDS.has(option.id)),
  );
  return descriptor?.type === "select" && descriptor.options.length > 0
    ? descriptor.options.map((choice) => ({ value: choice.id, label: choice.label }))
    : null;
}

export function withProviderRouting(
  config: FlywheelConfig,
  instanceId: string,
  routing: FlywheelProviderRouting,
): FlywheelConfig {
  const providerRouting = { ...config.providerRouting };
  delete providerRouting[instanceId];
  return {
    ...config,
    providerRouting:
      routing === "normal" ? providerRouting : { ...providerRouting, [instanceId]: routing },
  };
}

export function clampPercent(value: number | null, max: number) {
  return value === null || !Number.isFinite(value)
    ? 0
    : Math.min(max, Math.max(0, Math.round(value)));
}

export function moveItem<T>(items: readonly T[], index: number, offset: -1 | 1): readonly T[] {
  const target = index + offset;
  if (index < 0 || target < 0 || target >= items.length) return items;
  const next = [...items];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

export function withoutIndex<T>(items: readonly T[], index: number): readonly T[] {
  return items.filter((_, position) => position !== index);
}

export function hasSelection(list: readonly ModelSelection[], selection: ModelSelection) {
  return list.some(
    (item) => item.instanceId === selection.instanceId && item.model === selection.model,
  );
}
