import type { ServerProvider } from "@t3tools/contracts";
export type ProviderInstanceEntry = Pick<ServerProvider, "instanceId" | "models" | "enabled"> & {
  readonly displayName: string;
  readonly isAvailable: boolean;
};
export function routingEntries(providers: readonly ServerProvider[]): ProviderInstanceEntry[] {
  return providers.map((p) => ({
    instanceId: p.instanceId,
    models: p.models,
    enabled: p.enabled,
    isAvailable: p.availability !== "unavailable" && p.installed && p.status !== "error",
    displayName: p.displayName ?? p.instanceId,
  }));
}
