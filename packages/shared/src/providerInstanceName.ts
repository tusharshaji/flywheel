import {
  defaultInstanceIdForDriver,
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ServerProvider,
} from "@t3tools/contracts";

export type ProviderInstanceNameSnapshot = Pick<
  ServerProvider,
  "instanceId" | "driver" | "displayName"
>;

export function humanizeSlug(slug: string): string {
  return slug
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export const providerDriverLabel = (driver: ProviderDriverKind) =>
  PROVIDER_DISPLAY_NAMES[driver] ?? humanizeSlug(driver);

function isUnnamedInstance(snapshot: ProviderInstanceNameSnapshot) {
  const name = snapshot.displayName?.trim();
  return !name || name === providerDriverLabel(snapshot.driver);
}

/**
 * Unnamed instances of a provider that has several read "Codex 1", "Codex 2": the default instance
 * is 1, an id ending in _N keeps N, and the rest (such as random account ids) take the next free.
 */
export function numberedProviderInstanceName(
  snapshot: ProviderInstanceNameSnapshot,
  siblings: Iterable<ProviderInstanceNameSnapshot>,
): string | null {
  const label = providerDriverLabel(snapshot.driver);
  // ACP Registry instances are different agents, named after the agent rather than the driver.
  if (snapshot.driver === "acpRegistry" || !isUnnamedInstance(snapshot)) return null;
  const sameDriver = Array.from(siblings).filter((sibling) => sibling.driver === snapshot.driver);
  if (sameDriver.length < 2) return null;
  const defaultId = defaultInstanceIdForDriver(snapshot.driver);
  // Id order, default first, so a list in any order numbers the same way.
  const unnamed = sameDriver
    .filter(isUnnamedInstance)
    .sort(
      (a, b) =>
        Number(b.instanceId === defaultId) - Number(a.instanceId === defaultId) ||
        a.instanceId.localeCompare(b.instanceId),
    );
  const numbers = new Map<string, number>();
  // Numbers a sibling already carries in its own name, such as "Codex 2", are never reused.
  const used = new Set<number>(
    sameDriver.flatMap((sibling) => {
      const match = new RegExp(`^${escapeRegExp(label)} (\\d+)$`, "u").exec(
        sibling.displayName?.trim() ?? "",
      );
      return match ? [Number(match[1])] : [];
    }),
  );
  const suffix = (instanceId: string) => {
    const match = /_(\d+)$/u.exec(instanceId);
    return match ? Number(match[1]) : null;
  };
  for (const sibling of unnamed) {
    const own = sibling.instanceId === defaultId ? 1 : suffix(sibling.instanceId);
    if (own !== null && own > 0 && !used.has(own)) {
      numbers.set(sibling.instanceId, own);
      used.add(own);
    }
  }
  let next = 1;
  for (const sibling of unnamed) {
    if (numbers.has(sibling.instanceId)) continue;
    while (used.has(next)) next++;
    numbers.set(sibling.instanceId, next);
    used.add(next);
  }
  const number = numbers.get(snapshot.instanceId);
  return number === undefined ? null : `${label} ${number}`;
}
