import { EnvironmentId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import type { ServerProvider } from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { DEFAULT_FLYWHEEL_CONFIG } from "@t3tools/shared/flywheel/flywheelModel";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { useFlywheelStore } from "../../flywheel/flywheelStore";
import { AgentRoutingSettingsView } from "./AgentRoutingSettings";

const environmentId = EnvironmentId.make("env-routing");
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
  useFlywheelStore.setState({ config: DEFAULT_FLYWHEEL_CONFIG });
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

  await expect.element(screen.getByRole("combobox", { name: "Codex routing" })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Cursor");
  expect(screen.container.textContent).not.toContain("Grok");

  await screen.getByRole("combobox", { name: "Codex routing" }).click();
  await page.getByRole("option", { name: "Off" }).click();
  expect(useFlywheelStore.getState().config.providerRouting).toEqual({ codex: "off" });

  await screen.getByRole("combobox", { name: "Codex routing" }).click();
  await page.getByRole("option", { name: "Normal" }).click();
  expect(useFlywheelStore.getState().config.providerRouting).toEqual({});
});

it("offers a way to connect a provider when none is ready", async () => {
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
  useFlywheelStore.setState({
    config: {
      ...DEFAULT_FLYWHEEL_CONFIG,
      tierOverrides: {
        strong: {
          model: { instanceId: ProviderInstanceId.make("cursor"), model: "cursor-model" },
          effort: "high",
        },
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

  const picker = screen.getByRole("button", { name: "Strong model" });
  await expect.element(picker).toHaveTextContent("cursor-model · Unavailable");
  expect(screen.container.textContent).not.toContain("Codex model");

  await screen.getByRole("button", { name: "Strong model: use Auto" }).click();
  expect(useFlywheelStore.getState().config.tierOverrides).toEqual({});
  await expect
    .element(screen.getByRole("button", { name: "Strong model" }))
    .toHaveTextContent("Auto");
});
