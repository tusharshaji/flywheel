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
  pickBalanced,
  profileLabel,
  resolveProfile,
  resolveRoleTargets,
  selectedTasks,
  stripFlywheelMarkup,
  SUBAGENT_BALANCE_GAIN,
  type FlywheelConfig,
} from "./flywheelModel";
import { isRunnable, readQuota, similarTierCandidates } from "./flywheelQuota";
import { flywheelThreadKey, useFlywheelStore, withEvent, type FlywheelRun } from "./flywheelStore";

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

function formatHeadroom(points: number) {
  return `${Math.round(points)} points above reserve`;
}

/**
 * Where roles without their own model should run: the lead, or another provider with clearly
 * more usage left when balancing is on. `current` is where they run now.
 */
export function balanceSubagents(input: {
  readonly config: FlywheelConfig;
  readonly lead: ModelSelection;
  readonly current: ModelSelection;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly now: number;
}): { readonly target: ModelSelection; readonly reason: string | null } {
  if (!input.config.balanceUsage || input.config.subagents.mode === "none")
    return { target: input.lead, reason: null };
  const read = (selection: ModelSelection) =>
    readQuota(selection, input.providers, input.sources, input.now);
  // A target that disconnected or stopped reporting usage falls back to the lead.
  const current =
    input.current.instanceId === input.lead.instanceId ||
    (isRunnable(input.entries, input.current) && !read(input.current).unknown)
      ? input.current
      : input.lead;
  const pick = pickBalanced({
    current,
    candidates: similarTierCandidates(input.entries, input.lead, true),
    reserves: input.config.reserves,
    read,
    minGain: SUBAGENT_BALANCE_GAIN,
    now: input.now,
  });
  if (pick === null) return { target: current, reason: null };
  const from = describeSelection(input.entries, current).providerLabel;
  const to = describeSelection(input.entries, pick.selection).providerLabel;
  return {
    target: pick.selection,
    reason: `${to} is ${formatHeadroom(pick.to.points)}; ${from} is ${formatHeadroom(pick.from.points)}.`,
  };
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
  const balance = balanceSubagents({
    config,
    lead: input.lead,
    current: input.lead,
    entries: input.providerInstanceEntries,
    providers: (readEnvironmentProviders(input.environmentId) ?? []) as ServerProvider[],
    sources:
      appAtomRegistry.get(environmentPresentations.serverConfigsAtom).get(input.environmentId)
        ?.usageLimitSources ?? [],
    now,
  });
  const roles = resolveRoleTargets({ config, lead: balance.target, describe });
  const contract = buildFlywheelContract({
    config,
    profile,
    tasks,
    roles,
    leadLabel: `${lead.providerLabel} · ${lead.modelLabel}`,
  });
  const balanced = balance.reason === null ? null : describe(balance.target);
  const commit = () => {
    const now = Date.now();
    const run: FlywheelRun = {
      threadKey,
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
      subagentTarget: balance.reason === null ? null : balance.target,
      teamBrief: buildTeamBrief({ config, roles }),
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
          balanced ? `Subagents: ${balanced.providerLabel} · ${balanced.modelLabel}` : "",
          tasks.length ? `Focus: ${tasks.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      ),
    );
  };
  return { text: `${input.text.trimEnd()}\n\n${contract}`, commit };
}
