import type { EnvironmentId, ModelSelection, ThreadId } from "@t3tools/contracts";

import type { ProviderInstanceEntry } from "../providerInstances";
import {
  buildFlywheelContract,
  profileLabel,
  resolveProfile,
  resolveRoleTargets,
  selectedTasks,
  stripFlywheelMarkup,
} from "./flywheelModel";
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
  const contract = buildFlywheelContract({
    config,
    profile,
    tasks,
    roles: resolveRoleTargets({ config, lead: input.lead, describe }),
    leadLabel: `${lead.providerLabel} · ${lead.modelLabel}`,
  });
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
      iteration: 1,
      status: "running",
      statusDetail: null,
      lead: input.lead,
      originalLead: input.lead,
      pendingSwitch: null,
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
          tasks.length ? `Focus: ${tasks.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      ),
    );
  };
  return { text: `${input.text.trimEnd()}\n\n${contract}`, commit };
}
