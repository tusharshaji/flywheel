import {
  EnvironmentId,
  FlywheelError,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import type { ServerProvider } from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import {
  DEFAULT_FLYWHEEL_CONFIG,
  presetFromConfig,
  type FlywheelConfig,
} from "@t3tools/shared/flywheel/flywheelModel";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  flywheelConfigFor,
  receiveFlywheelPreferences,
  useFlywheelStore,
} from "../../flywheel/flywheelStore";
import { serverEnvironment } from "../../state/server";
import { AgentRoutingSettingsView } from "./AgentRoutingSettings";

const environmentId = EnvironmentId.make("env-routing");

function seed(config: FlywheelConfig) {
  useFlywheelStore.setState({
    preferences: {
      [environmentId]: { server: { schemaVersion: 1, config, presets: [], updatedAt: 0 } },
    },
  });
}

/** The server echoes what it saved, as `flywheel.preferences.set` does. */
function mockSave() {
  return vi
    .spyOn(serverEnvironment.setFlywheelPreferences, "run")
    .mockImplementation((_registry, payload) => Effect.succeed(payload.input.preferences));
}
function provider(id: string, name: string, overrides: Partial<ServerProvider> = {}) {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(id),
    displayName: name,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ slug: `${id}-model`, name: `${name} model`, isCustom: false, capabilities: {} }],
    slashCommands: [],
    skills: [],
    ...overrides,
  } as ServerProvider;
}

it("lists only connected providers and saves a routing change", async () => {
  useFlywheelStore.setState({ preferences: {} });
  const providers = [
    provider("codex", "Codex"),
    provider("cursor", "Cursor", { availability: "unavailable" }),
    provider("grok", "Grok", { enabled: false }),
  ];
  await using screen = await render(
    <AgentRoutingSettingsView
      environmentId={environmentId}
      settings={DEFAULT_UNIFIED_SETTINGS}
      providers={providers}
      sources={[]}
    />,
  );

  using save = mockSave();
  await expect.element(screen.getByRole("status", { name: "Loading" })).toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Codex routing" }))
    .not.toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
  const config = { ...DEFAULT_FLYWHEEL_CONFIG, maxIterations: 3 };
  const preset = presetFromConfig("Remote preset", config);
  receiveFlywheelPreferences(environmentId, {
    schemaVersion: 1,
    config,
    presets: [preset],
    updatedAt: 1,
  });
  await expect.element(screen.getByRole("combobox", { name: "Codex routing" })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Cursor");
  expect(screen.container.textContent).not.toContain("Grok");

  await screen.getByRole("combobox", { name: "Codex routing" }).click();
  await page.getByRole("option", { name: "Off" }).click();
  expect(flywheelConfigFor(environmentId).providerRouting).toEqual({ codex: "off" });

  await screen.getByRole("combobox", { name: "Codex routing" }).click();
  await page.getByRole("option", { name: "Normal" }).click();
  expect(flywheelConfigFor(environmentId).providerRouting).toEqual({});
  await vi.waitFor(() =>
    expect(save).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        environmentId,
        input: {
          preferences: expect.objectContaining({
            config: expect.objectContaining({
              maxIterations: 3,
              providerRouting: {},
              verificationCommand: "",
            }),
            presets: [preset],
          }),
        },
      }),
    ),
  );
  await vi.waitFor(() =>
    expect(useFlywheelStore.getState().preferences[environmentId]?.draft).toBeNull(),
  );
});

it("retries a failed legacy import and records it after the save succeeds", async () => {
  const id = EnvironmentId.make("env-legacy-import");
  const original = useFlywheelStore.getState();
  const legacyConfig = { ...DEFAULT_FLYWHEEL_CONFIG, maxIterations: 3 };
  const firstSave = Promise.withResolvers<void>();
  const saveStarted = Promise.withResolvers<void>();
  using _permission = vi
    .spyOn(serverEnvironment.setFlywheelPreferences, "permissionAtom")
    .mockReturnValue(Atom.make(true));
  using save = mockSave().mockImplementationOnce(() => {
    saveStarted.resolve();
    return Effect.promise(() => firstSave.promise).pipe(
      Effect.andThen(Effect.fail(new FlywheelError({ message: "Save failed" }))),
    );
  });
  try {
    useFlywheelStore.setState({ legacyConfig });
    receiveFlywheelPreferences(id, null);
    receiveFlywheelPreferences(id, null);
    await saveStarted.promise;
    expect(save).toHaveBeenCalledTimes(1);
    expect(useFlywheelStore.getState().importedEnvironments).not.toContain(id);

    firstSave.resolve();
    await vi.waitFor(() => expect(useFlywheelStore.getState().preferences[id]?.draft).toBeNull());
    expect(useFlywheelStore.getState().importedEnvironments).not.toContain(id);

    receiveFlywheelPreferences(id, null);
    await vi.waitFor(() => expect(useFlywheelStore.getState().importedEnvironments).toContain(id));
    expect(save).toHaveBeenCalledTimes(2);
    expect(useFlywheelStore.getState().preferences[id]?.server).toMatchObject({
      config: { maxIterations: 3 },
      imported: true,
    });
  } finally {
    firstSave.resolve();
    useFlywheelStore.setState({
      legacyConfig: original.legacyConfig,
      importedEnvironments: original.importedEnvironments,
      preferences: original.preferences,
    });
  }
});

it("edits reserves and the commit cadence with sliders", async () => {
  seed({
    ...DEFAULT_FLYWHEEL_CONFIG,
    maxQuotaSpend: 0,
    reserves: { ...DEFAULT_FLYWHEEL_CONFIG.reserves, sessionPercent: 25 },
  });
  await using screen = await render(
    <AgentRoutingSettingsView
      environmentId={environmentId}
      settings={DEFAULT_UNIFIED_SETTINGS}
      providers={[provider("codex", "Codex")]}
      sources={[]}
    />,
  );
  using save = mockSave();

  const session = screen.getByRole("slider", { name: "5-hour reserve" });
  await expect.element(session).toHaveAttribute("aria-valuetext", "25%");
  await expect
    .element(screen.getByRole("slider", { name: "Max spend per run" }))
    .toHaveAttribute("aria-valuetext", "Off");
  (session.element() as HTMLInputElement).focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(session).toHaveAttribute("aria-valuetext", "30%");
  expect(flywheelConfigFor(environmentId).reserves.sessionPercent).toBe(30);

  const cadence = screen.getByRole("slider", { name: "Commit cadence" });
  await expect.element(cadence).toHaveAttribute("aria-valuetext", "Manual");
  (cadence.element() as HTMLInputElement).focus();
  await userEvent.keyboard("{ArrowRight}{ArrowRight}");
  await expect.element(cadence).toHaveAttribute("aria-valuetext", "Milestones");
  expect(flywheelConfigFor(environmentId).ciLevel).toBe("milestones");
  await vi.waitFor(() => expect(save).toHaveBeenCalled());
});

it("marks tier pins and fallbacks whose provider is set to Fallback or Off", async () => {
  const codex = ProviderInstanceId.make("codex");
  const grok = ProviderInstanceId.make("grok");
  seed({
    ...DEFAULT_FLYWHEEL_CONFIG,
    providerRouting: { codex: "fallback", grok: "off" },
    tierOverrides: { strong: { model: { instanceId: codex, model: "codex-model" }, effort: null } },
    fallbacks: [{ instanceId: grok, model: "grok-model" }],
  });
  await using screen = await render(
    <AgentRoutingSettingsView
      environmentId={environmentId}
      settings={DEFAULT_UNIFIED_SETTINGS}
      providers={[provider("codex", "Codex"), provider("grok", "Grok")]}
      sources={[]}
    />,
  );

  await expect.element(screen.getByRole("heading", { name: /^Strong\s*Fallback$/ })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: /^Light$/ })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: /Grok model\s*Off$/ })).toBeVisible();
});

it("offers a way to connect a provider when none is ready", async () => {
  seed(DEFAULT_FLYWHEEL_CONFIG);
  const providers = [provider("cursor", "Cursor", { enabled: false })];
  await using screen = await render(
    <AgentRoutingSettingsView
      environmentId={environmentId}
      settings={DEFAULT_UNIFIED_SETTINGS}
      providers={providers}
      sources={[]}
    />,
  );

  await expect.element(screen.getByText("No connected providers")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Providers" })).toBeVisible();
});

it("shows a tier pinned to a disconnected provider as unavailable and clears it to Auto", async () => {
  seed({
    ...DEFAULT_FLYWHEEL_CONFIG,
    tierOverrides: {
      strong: {
        model: { instanceId: ProviderInstanceId.make("cursor"), model: "cursor-model" },
        effort: "high",
      },
    },
  });
  const providers = [
    provider("codex", "Codex"),
    provider("cursor", "Cursor", { availability: "unavailable" }),
  ];
  await using screen = await render(
    <AgentRoutingSettingsView
      environmentId={environmentId}
      settings={DEFAULT_UNIFIED_SETTINGS}
      providers={providers}
      sources={[]}
    />,
  );

  using save = mockSave();
  const picker = screen.getByRole("button", { name: "Strong model" });
  await expect.element(picker).toHaveTextContent("cursor-model · Unavailable");
  expect(screen.container.textContent).not.toContain("Codex model");

  await screen.getByRole("button", { name: "Strong model: use Auto" }).click();
  expect(flywheelConfigFor(environmentId).tierOverrides).toEqual({});
  await expect
    .element(screen.getByRole("button", { name: "Strong model" }))
    .toHaveTextContent("Auto");
  await vi.waitFor(() => expect(save).toHaveBeenCalled());
});
