import type {
  EnvironmentId,
  ModelSelection,
  ServerProvider,
  ThreadId,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";

import type { ProviderInstanceEntry } from "../providerInstances";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironmentProviders } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import {
  buildFlywheelContract,
  buildTeamBrief,
  STRENGTHS,
  type TeamModels,
  profileLabel,
  resolveProfile,
  resolveRoleTargets,
  selectedTasks,
  stripFlywheelMarkup,
  type FlywheelConfig,
} from "./flywheelModel";
import { readQuota } from "./flywheelQuota";
import { routeByStrength, teamModels, type StrengthRouting } from "./flywheelRouting";
import { flywheelThreadKey, useFlywheelStore, withEvent, type FlywheelRun } from "./flywheelStore";

/** "Light: X · Standard: Y · Strong: Z", for the Activity list. */
export function describeModels(models: TeamModels) {
  return STRENGTHS.flatMap((strength) => {
    const best = models[strength][0];
    return best ? [`${strength[0]?.toUpperCase()}${strength.slice(1)}: ${best.label}`] : [];
  }).join("\n");
}

export function describeSelection(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  selection: ModelSelection,
) {
  const entry = entries.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = entry?.models.find((candidate) => candidate.slug === selection.model);
  return {
    modelLabel: model?.name ?? selection.model,
    providerLabel: entry?.displayName ?? String(selection.instanceId),
  };
}

/**
 * Subagent models by strength, from every ready provider, or only the lead's provider when
 * balancing is off. Null when the session uses no subagents.
 */
export function routeSubagents(input: {
  readonly config: FlywheelConfig;
  readonly lead: ModelSelection;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly now: number;
}): StrengthRouting | null {
  if (input.config.subagents.mode === "none") return null;
  return routeByStrength({
    entries: input.entries,
    reserves: input.config.reserves,
    read: (selection) => readQuota(selection, input.providers, input.sources, input.now),
    ...(input.config.balanceUsage ? {} : { onlyInstance: input.lead.instanceId }),
  });
}

export function selectionLabel(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  selection: ModelSelection,
) {
  const described = describeSelection(entries, selection);
  return `${described.providerLabel} · ${described.modelLabel}`;
}

/**
 * While Flywheel is armed and the thread has no live run, returns the text with the session
 * contract appended and a commit that starts the run. Call commit only once the turn has
 * started, so a rejected or failed send leaves no run behind.
 */
export function prepareFlywheelSend(input: {
  readonly text: string;
  readonly messageId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly lead: ModelSelection;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
}): { readonly text: string; readonly commit: () => void } | null {
  const store = useFlywheelStore.getState();
  if (!store.armed) return null;
  const threadKey = flywheelThreadKey(input.environmentId, input.threadId);
  const existing = store.runs[threadKey];
  if (existing && existing.status !== "ended") return null;

  const { config } = store;
  const objective = stripFlywheelMarkup(input.text);
  const profile = resolveProfile(config, objective);
  const tasks = selectedTasks(config, profile);
  const describe = (selection: ModelSelection) =>
    describeSelection(input.providerInstanceEntries, selection);
  const lead = describe(input.lead);
  const now = Date.now();
  const routing = routeSubagents({
    config,
    lead: input.lead,
    entries: input.providerInstanceEntries,
    providers: (readEnvironmentProviders(input.environmentId) ?? []) as ServerProvider[],
    sources:
      appAtomRegistry.get(environmentPresentations.serverConfigsAtom).get(input.environmentId)
        ?.usageLimitSources ?? [],
    now,
  });
  const models =
    routing === null
      ? null
      : teamModels(routing, (selection) =>
          selectionLabel(input.providerInstanceEntries, selection),
        );
  const roles = resolveRoleTargets({ config, lead: input.lead, describe });
  const contract = buildFlywheelContract({
    config,
    profile,
    tasks,
    roles,
    models,
    leadLabel: `${lead.providerLabel} · ${lead.modelLabel}`,
  });
  const commit = () => {
    const now = Date.now();
    const run: FlywheelRun = {
      threadKey,
      config,
      environmentId: input.environmentId,
      threadId: input.threadId,
      objective,
      profile,
      startedAt: now,
      startMessageId: input.messageId,
      deadlineAt:
        config.duration.kind === "minutes" ? now + config.duration.minutes * 60_000 : null,
      maxIterations: config.maxIterations,
      autonomy: config.autonomy,
      sentAutonomy: config.autonomy,
      iteration: 1,
      status: "running",
      statusDetail: null,
      lead: input.lead,
      originalLead: input.lead,
      pendingSwitch: null,
      subagentModels: models,
      teamBrief: buildTeamBrief({ config, roles, models }),
      lowEffort: false,
      handledMessageIds: [],
      events: [],
      decisions: [],
      panelOpen: true,
    };
    const current = useFlywheelStore.getState();
    // Arming is one-shot: once a session starts, the next message is ordinary again.
    current.setArmed(false);
    current.putRun(
      withEvent(
        run,
        `Started ${config.profile === "auto" && profile !== "auto" ? `Auto → ${profileLabel(profile)}` : profileLabel(profile)} session`,
        [
          `Lead: ${lead.providerLabel} · ${lead.modelLabel}`,
          models ? describeModels(models) : "",
          tasks.length ? `Focus: ${tasks.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      ),
    );
  };
  return { text: `${input.text.trimEnd()}\n\n${contract}`, commit };
}
