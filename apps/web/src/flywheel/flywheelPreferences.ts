import type { FlywheelPreferences } from "@t3tools/contracts";

import {
  decodeFlywheelConfig,
  DEFAULT_FLYWHEEL_CONFIG,
  type FlywheelConfig,
  type FlywheelPreset,
} from "./flywheelModel";

/** Local edits not yet echoed by the server, shown instead of the server value. */
export interface FlywheelPreferencesDraft {
  readonly config: FlywheelConfig;
  readonly presets: readonly FlywheelPreset[];
}

export interface EnvironmentFlywheelPreferences {
  /** Undefined until the environment answers; null when it has nothing saved. */
  readonly server?: FlywheelPreferences | null;
  readonly draft?: FlywheelPreferencesDraft | null;
}

const EMPTY_PRESETS: readonly FlywheelPreset[] = [];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Key order differs between local objects and the server's schema encoding. */
function canonical(value: unknown) {
  return JSON.stringify(value, (_key, inner: unknown) =>
    isRecord(inner)
      ? Object.fromEntries(
          Object.entries(inner).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : inner,
  );
}

/** The verification command runs on the server's machine, so it is never saved as a default. */
export function savedConfig(config: unknown): Required<FlywheelConfig> {
  return { ...decodeFlywheelConfig(config), verificationCommand: "" };
}

export function effectiveFlywheelConfig(
  entry: EnvironmentFlywheelPreferences | undefined,
  verificationCommand: string,
): Required<FlywheelConfig> {
  return {
    ...decodeFlywheelConfig(
      entry?.draft?.config ?? entry?.server?.config ?? DEFAULT_FLYWHEEL_CONFIG,
    ),
    verificationCommand,
  };
}

export function effectiveFlywheelPresets(entry: EnvironmentFlywheelPreferences | undefined) {
  return entry?.draft?.presets ?? entry?.server?.presets ?? EMPTY_PRESETS;
}

export function sameSavedPreferences(
  a: FlywheelPreferencesDraft,
  b: Pick<FlywheelPreferences, "config" | "presets">,
) {
  return (
    canonical(savedConfig(a.config)) === canonical(savedConfig(b.config)) &&
    canonical(a.presets) === canonical(b.presets)
  );
}

/** Takes a server answer; the draft is dropped once the server holds the same value. */
export function withServerPreferences(
  entry: EnvironmentFlywheelPreferences | undefined,
  server: FlywheelPreferences | null,
): EnvironmentFlywheelPreferences {
  const draft = entry?.draft ?? null;
  return {
    server,
    draft: draft && server && sameSavedPreferences(draft, server) ? null : draft,
  };
}

/** Applies a config edit as a draft, or returns null when nothing that is saved changed. */
export function withConfigEdit(
  entry: EnvironmentFlywheelPreferences | undefined,
  next: FlywheelConfig,
): FlywheelPreferencesDraft | null {
  if (entry?.server === undefined) return null;
  const current = {
    config: effectiveFlywheelConfig(entry, ""),
    presets: effectiveFlywheelPresets(entry),
  };
  const draft = { config: savedConfig(next), presets: current.presets };
  return sameSavedPreferences(draft, current) ? null : draft;
}

export function withPresetsEdit(
  entry: EnvironmentFlywheelPreferences | undefined,
  presets: readonly FlywheelPreset[],
): FlywheelPreferencesDraft | null {
  if (entry?.server === undefined) return null;
  return { config: effectiveFlywheelConfig(entry, ""), presets };
}

export function toServerPreferences(
  draft: FlywheelPreferencesDraft,
  server: FlywheelPreferences | null,
  now: number,
  imported: boolean,
): FlywheelPreferences {
  return {
    schemaVersion: 1,
    config: savedConfig(draft.config),
    presets: draft.presets.filter((preset) => !preset.builtIn),
    updatedAt: now,
    ...(imported || server?.imported ? { imported: true } : {}),
  };
}

/** The browser-stored defaults move to an environment once, the first time it has none. */
export function shouldImportLegacyConfig(input: {
  readonly server: FlywheelPreferences | null;
  readonly legacy: FlywheelConfig | null;
  readonly importedEnvironments: readonly string[];
  readonly environmentId: string;
}) {
  return (
    input.server === null &&
    input.legacy !== null &&
    !input.importedEnvironments.includes(input.environmentId)
  );
}

/** Saving under an existing name replaces that preset, since its id follows the name. */
export function withPreset(presets: readonly FlywheelPreset[], preset: FlywheelPreset) {
  return presets.some((candidate) => candidate.id === preset.id)
    ? presets.map((candidate) => (candidate.id === preset.id ? preset : candidate))
    : [...presets, preset];
}

export function presetMatches(config: FlywheelConfig, preset: FlywheelPreset) {
  const { duration, maxIterations, autonomy, ciLevel, balanceUsage } = preset.settings;
  return (
    canonical(config.duration) === canonical(duration) &&
    config.maxIterations === maxIterations &&
    config.autonomy === autonomy &&
    (config.ciLevel ?? "manual") === ciLevel &&
    (balanceUsage === undefined || config.balanceUsage === balanceUsage)
  );
}
