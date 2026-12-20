import type {
  RuntimeMode,
  EnvironmentId,
  ModelSelection,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";

import type { ProviderInstanceEntry } from "../providerInstances";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironmentProviders } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import {
  flywheelTurnModes,
  buildFlywheelContract,
  buildTeamBrief,
  STRENGTHS,
  type TeamModels,
  profileLabel,
  resolveProfile,
  resolveRoleTargets,
  selectedTasks,
  stripFlywheelMarkup,
} from "./flywheelModel";
import { providerHeld, readQuota, reserveHolds } from "./flywheelQuota";
import { describeSelection, routeSubagents } from "./flywheelRouting";
export { describeSelection } from "./flywheelRouting";
import { teamModels } from "./flywheelRouting";
import {
  clearVerificationCommand,
  sendAction,
  flywheelConfigFor,
  flywheelThreadKey,
  useFlywheelStore,
  withEvent,
  type FlywheelRun,
} from "./flywheelStore";

/** "Light: X · Standard: Y · Strong: Z", for the Activity list. */
function describeModels(models: TeamModels) {
  return STRENGTHS.flatMap((strength) => {
    const best = models[strength][0];
    return best ? [`${strength[0]?.toUpperCase()}${strength.slice(1)}: ${best.label}`] : [];
  }).join("\n");
}

function selectionLabel(entries: ReadonlyArray<ProviderInstanceEntry>, selection: ModelSelection) {
  const described = describeSelection(entries, selection);
  return `${described.providerLabel} · ${described.modelLabel}`;
}

/**
 * While Flywheel is armed and the thread has no live run, returns the text with the session
 * contract appended and a commit that starts the run. Call commit only once the turn has
 * started, so a rejected or failed send leaves no run behind.
 */
export function prepareFlywheelSend(input: {
  readonly runtimeMode: RuntimeMode;
  readonly text: string;
  readonly messageId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly lead: ModelSelection;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
}) {
  const store = useFlywheelStore.getState();
  if (!store.armed) return null;
  const threadKey = flywheelThreadKey(input.environmentId, input.threadId);
  const existing = store.runs[threadKey];
  if (existing && existing.status !== "ended") return null;

  const config = flywheelConfigFor(input.environmentId);
  const objective = stripFlywheelMarkup(input.text);
  const profile = resolveProfile(config, objective);
  const tasks = selectedTasks(config, profile);
  const describe = (selection: ModelSelection) =>
    describeSelection(input.providerInstanceEntries, selection);
  const lead = describe(input.lead);
  const now = Date.now();
  const providers = (readEnvironmentProviders(input.environmentId) ?? []) as ServerProvider[];
  const sources =
    appAtomRegistry.get(environmentPresentations.serverConfigsAtom).get(input.environmentId)
      ?.usageLimitSources ?? [];
  const holds = reserveHolds(
    [],
    [
      input.lead,
      ...config.roles.flatMap((role) => (role.enabled && role.model ? [role.model] : [])),
    ],
    config.reserves.sessionPercent,
    (selection) => readQuota(selection, providers, sources, now),
  );
  const routing = routeSubagents({
    config,
    lead: input.lead,
    entries: input.providerInstanceEntries.filter(
      (entry) => !providerHeld(holds, entry.instanceId, providers),
    ),
    providers,
    sources,
    now,
  });
  const models =
    routing === null
      ? null
      : teamModels(routing, (selection) =>
          selectionLabel(input.providerInstanceEntries, selection),
        );
  const roles = resolveRoleTargets({ config, lead: input.lead, describe }).filter(
    (role) => !providerHeld(holds, role.selection.instanceId, providers),
  );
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
      reserveHolds: holds,
      buildRuntimeMode: input.runtimeMode,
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
    // Arming is one-shot: once a session starts, the next message is ordinary again.
    useFlywheelStore.getState().setArmed(false);
    clearVerificationCommand(input.environmentId, config.verificationCommand);
    const started = withEvent(
      run,
      `Started ${config.profile === "auto" && profile !== "auto" ? `Auto → ${profileLabel(profile)}` : profileLabel(profile)} session`,
      [
        `Lead: ${lead.providerLabel} · ${lead.modelLabel}`,
        models ? describeModels(models) : "",
        tasks.length ? `Focus: ${tasks.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
    return sendAction(started, { type: "start", run: started });
  };
  return {
    modes: flywheelTurnModes(config.autonomy, input.runtimeMode),
    text: `${input.text.trimEnd()}\n\n${contract}`,
    commit,
  };
}
