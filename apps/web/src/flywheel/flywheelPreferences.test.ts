import type { FlywheelPreferences } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_FLYWHEEL_CONFIG,
  BUILT_IN_FLYWHEEL_PRESETS,
  presetFromConfig,
} from "./flywheelModel";
import {
  effectiveFlywheelConfig,
  shouldImportLegacyConfig,
  toServerPreferences,
  withConfigEdit,
  withPreset,
  withPresetsEdit,
  withServerPreferences,
} from "./flywheelPreferences";

const server = (overrides: Partial<FlywheelPreferences> = {}): FlywheelPreferences => ({
  schemaVersion: 1,
  config: DEFAULT_FLYWHEEL_CONFIG,
  presets: [],
  updatedAt: 1,
  ...overrides,
});

describe("Flywheel preferences", () => {
  it("shows a draft over the server value until the server echoes it", () => {
    const saved = server();
    const draft = withConfigEdit({ server: saved }, { ...saved.config, ciLevel: "milestones" })!;
    expect(effectiveFlywheelConfig({ server: saved, draft }, "pnpm test")).toMatchObject({
      ciLevel: "milestones",
      verificationCommand: "pnpm test",
    });

    // An older answer leaves the draft; the echo with keys in another order clears it.
    expect(withServerPreferences({ server: saved, draft }, saved).draft).toBe(draft);
    const { ciLevel: _ciLevel, ...rest } = saved.config;
    const echo = server({
      config: Object.fromEntries(
        Object.entries({ ...rest, ciLevel: "milestones" }).toReversed(),
      ) as FlywheelPreferences["config"],
      updatedAt: 2,
    });
    expect(withServerPreferences({ server: saved, draft }, echo)).toEqual({
      server: echo,
      draft: null,
    });
  });

  it("falls back to the defaults and never saves the verification command", () => {
    expect(effectiveFlywheelConfig(undefined, "")).toEqual(DEFAULT_FLYWHEEL_CONFIG);
    expect(effectiveFlywheelConfig({ server: null }, "")).toEqual(DEFAULT_FLYWHEEL_CONFIG);
    // Typing only the per-send command is not a saved change.
    expect(
      withConfigEdit(
        { server: server() },
        { ...DEFAULT_FLYWHEEL_CONFIG, verificationCommand: "x" },
      ),
    ).toBeNull();
    const saved = toServerPreferences(
      {
        config: { ...DEFAULT_FLYWHEEL_CONFIG, verificationCommand: "rm -rf /" },
        presets: [BUILT_IN_FLYWHEEL_PRESETS[0]!],
      },
      server({ imported: true }),
      5,
      false,
    );
    expect(saved).toMatchObject({ updatedAt: 5, presets: [], imported: true });
    expect(saved.config.verificationCommand).toBe("");
  });

  it("imports the browser's defaults once per environment that has none", () => {
    const input = {
      server: null,
      legacy: DEFAULT_FLYWHEEL_CONFIG,
      importedEnvironments: ["other"],
      environmentId: "local",
    };
    expect(shouldImportLegacyConfig(input)).toBe(true);
    expect(shouldImportLegacyConfig({ ...input, importedEnvironments: ["local"] })).toBe(false);
    expect(shouldImportLegacyConfig({ ...input, server: server() })).toBe(false);
    expect(shouldImportLegacyConfig({ ...input, legacy: null })).toBe(false);
  });

  it("only builds config and preset drafts after the first server snapshot", () => {
    const config = { ...DEFAULT_FLYWHEEL_CONFIG, maxIterations: 3 };
    const presets = [presetFromConfig("Night", config)];
    expect(withConfigEdit(undefined, config)).toBeNull();
    expect(withPresetsEdit(undefined, presets)).toBeNull();
    expect(withConfigEdit({ server: null }, config)?.config).toEqual(config);
    expect(withPresetsEdit({ server: null }, presets)?.presets).toEqual(presets);
  });

  it("replaces a custom preset saved under the same name", () => {
    const first = presetFromConfig("Night", DEFAULT_FLYWHEEL_CONFIG);
    const second = presetFromConfig(" night ", { ...DEFAULT_FLYWHEEL_CONFIG, maxIterations: 3 });
    expect(withPreset([first], second)).toEqual([second]);
  });
});
