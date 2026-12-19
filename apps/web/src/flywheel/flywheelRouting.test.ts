import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../providerInstances";
import {
  buildTeamBrief,
  DEFAULT_FLYWHEEL_CONFIG,
  pickBalanced,
  resolveRoleTargets,
  type QuotaReading,
} from "./flywheelModel";
import { leadForTurn, routeByStrength, routeSubagents, teamModels } from "./flywheelRouting";

const effort = {
  optionDescriptors: [
    {
      id: "effort",
      label: "Effort",
      type: "select" as const,
      options: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
      ],
    },
  ],
};

const entry = (instanceId: string, models: readonly string[]) =>
  ({
    instanceId: instanceId as ProviderInstanceId,
    enabled: true,
    isAvailable: true,
    models: models.map((name) => ({ slug: name, name, isCustom: false, capabilities: effort })),
  }) as unknown as ProviderInstanceEntry;

const entries = [
  entry("codex", ["GPT Mini", "GPT Sol", "GPT Pro"]),
  entry("claude", ["Haiku", "Sonnet", "Opus"]),
  entry("gemini", ["Gemini Flash", "Gemini Pro"]),
];

const reading = (session: number | null): QuotaReading => ({
  session,
  weekly: null,
  unknown: session === null,
});

const reserves = { ...DEFAULT_FLYWHEEL_CONFIG.reserves, sessionPercent: 20, weeklyPercent: 10 };

describe("subagent routing by strength", () => {
  it("ranks preferred instances by adjusted room, excluding off, fallback and depleted instances", () => {
    const route = (left: number, weekly = 90) =>
      routeByStrength({
        entries: [...entries, entry("spare", ["Sonnet"])],
        reserves,
        providerRouting: { claude: "prefer", gemini: "fallback", spare: "off" },
        read: ({ instanceId }) =>
          instanceId === "claude" ? { ...reading(left), weekly } : reading(80),
      }).strong.map(({ selection }) => selection.instanceId);
    expect(route(70)).toEqual(["claude", "codex"]);
    expect(route(60)).toEqual(["codex", "claude"]);
    expect(route(90, 10)).toEqual(["codex"]);
  });

  it("pins an available model and effort, keeps a distinct alternative and falls back when depleted", () => {
    const model = { instanceId: "claude" as ProviderInstanceId, model: "Sonnet" };
    const route = (left: number) =>
      routeByStrength({
        entries,
        reserves,
        tierOverrides: {
          strong: { model, effort: "low" },
          light: { model: null, effort: "high" },
          standard: { model, effort: null },
        },
        read: ({ instanceId }) => reading(instanceId === "claude" ? left : 95),
      });
    const routing = route(50);
    expect(routing.strong[0]?.selection).toEqual({
      ...model,
      options: [{ id: "effort", value: "low" }],
    });
    expect(routing.strong[1]?.selection.instanceId).toBe("codex");
    expect(routing.light[0]?.effort).toBe("high");
    expect(routing.standard[0]?.effort).toBe("medium");
    expect(route(25).light.find((pick) => pick.selection.instanceId === "claude")?.effort).toBe(
      "medium",
    );
    expect(route(20).strong[0]?.selection.model).toBe("GPT Pro");
  });

  it("picks each strength from the provider with the most room, excluding providers at their five-hour reserve", () => {
    const usage: Record<string, number | null> = { codex: 15, claude: 76, gemini: null };
    const routing = routeByStrength({
      entries,
      reserves,
      read: (selection) => reading(usage[selection.instanceId] ?? null),
    });
    expect(routing.strong.map((pick) => pick.selection.instanceId)).toEqual(["claude", "gemini"]);
    expect(routing.strong[0]?.selection.model).toBe("Opus");
    expect(routing.standard.map((pick) => pick.selection.instanceId)).toEqual(["claude", "gemini"]);
    expect(routing.light[0]?.selection).toEqual({
      instanceId: "claude",
      model: "Haiku",
      options: [{ id: "effort", value: "low" }],
    });
  });

  it("uses a healthy provider's closest tier and honors the conservation toggle", () => {
    const routing = routeByStrength({
      entries,
      reserves: { ...reserves, reduceEffort: false },
      read: (pick) => reading(pick.instanceId === "gemini" ? 24 : 5),
    });
    expect(routing.standard[0]).toMatchObject({
      selection: { model: "Gemini Flash" },
      effort: "medium",
    });
    const lead = {
      instanceId: "codex" as ProviderInstanceId,
      model: "GPT Sol",
      options: [
        { id: "speed", value: "fast" },
        { id: "effort", value: "high" },
      ],
    } as ModelSelection;
    expect(leadForTurn(lead, entries, true).options).toEqual([
      { id: "speed", value: "fast" },
      { id: "effort", value: "medium" },
    ]);
    expect(leadForTurn(lead, entries, false)).toBe(lead);
  });

  it("lowers reasoning near a reserve and stays on the lead's provider when balancing is off", () => {
    const routing = routeByStrength({
      entries,
      reserves,
      read: () => reading(25),
      onlyInstance: "codex" as ProviderInstanceId,
    });
    expect(routing.strong).toHaveLength(1);
    expect(routing.strong[0]).toMatchObject({
      selection: { instanceId: "codex", model: "GPT Pro" },
      effort: "medium",
    });
  });

  it("routes to the selected lead even when its automatic routing is off and balancing is disabled", () => {
    const lead = { instanceId: "codex" as ProviderInstanceId, model: "GPT Sol" };
    const routing = routeSubagents({
      config: {
        ...DEFAULT_FLYWHEEL_CONFIG,
        balanceUsage: false,
        providerRouting: { codex: "off" },
        tierOverrides: {
          strong: {
            model: { instanceId: "claude" as ProviderInstanceId, model: "Opus" },
            effort: null,
          },
        },
      },
      lead,
      entries,
      providers: [],
      sources: [],
      now: 0,
    });
    expect(routing?.strong.map((pick) => pick.selection.instanceId)).toEqual(["codex"]);
  });
});

describe("team brief with routed models", () => {
  it("gives the lead a target per strength, an alternative provider, and role strengths", () => {
    const usage: Record<string, number> = { codex: 90, claude: 60, gemini: 40 };
    const routing = routeByStrength({
      entries,
      reserves,
      read: (selection) => reading(usage[selection.instanceId] ?? null),
    });
    const lead = { instanceId: "codex", model: "GPT Sol" } as ModelSelection;
    const brief = buildTeamBrief({
      config: DEFAULT_FLYWHEEL_CONFIG,
      roles: resolveRoleTargets({
        config: DEFAULT_FLYWHEEL_CONFIG,
        lead,
        describe: (selection) => ({
          providerLabel: selection.instanceId,
          modelLabel: selection.model,
        }),
      }),
      models: teamModels(routing, (selection) => `${selection.instanceId} · ${selection.model}`),
    });
    expect(brief).toContain(
      '- strong (design, hard bugs, risky changes and reviews): target: {providerInstanceId: "codex", model: "GPT Pro", options: {"effort":"high"}} (codex · GPT Pro, high reasoning); on another provider: target: {providerInstanceId: "claude", model: "Opus"',
    );
    expect(brief).toMatch(/Reviewer \([^)]*\): usually strong/);
    expect(brief).toContain("A review should run on a different provider");
    expect(
      buildTeamBrief({
        config: { ...DEFAULT_FLYWHEEL_CONFIG, crossProviderReview: false },
        roles: [],
        models: teamModels(routing, (selection) => selection.model),
      }),
    ).not.toContain("A review should run on a different provider");
  });
});

describe("lead balancing below a reserve", () => {
  it("moves off a provider below its reserve even when its window resets soon", () => {
    const now = 0;
    const codex = { instanceId: "codex", model: "GPT Sol" } as ModelSelection;
    const claude = { instanceId: "claude", model: "Sonnet" } as ModelSelection;
    const pick = pickBalanced({
      current: codex,
      candidates: [claude],
      reserves,
      read: (selection) =>
        selection.instanceId === "codex"
          ? { ...reading(15), sessionResetsAt: now + 9 * 60_000 }
          : reading(76),
      minGain: 25,
      now,
    });
    expect(pick?.selection).toEqual(claude);
  });
});
