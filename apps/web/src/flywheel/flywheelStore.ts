import type {
  ModelSelection,
  FlywheelAction,
  EnvironmentId,
  FlywheelPreferences,
  FlywheelSession,
} from "@t3tools/contracts";
import { FlywheelError } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  applyFlywheelPreset,
  decodeFlywheelConfig,
  presetFromConfig,
  sameLead,
  DEFAULT_FLYWHEEL_CONFIG,
  type FlywheelConfig,
  type FlywheelPreset,
} from "./flywheelModel";
import {
  effectiveFlywheelConfig,
  effectiveFlywheelPresets,
  savedConfig,
  shouldImportLegacyConfig,
  toServerPreferences,
  withConfigEdit,
  withPreset,
  withPresetsEdit,
  withServerPreferences,
  type EnvironmentFlywheelPreferences,
  type FlywheelPreferencesDraft,
} from "./flywheelPreferences";
import {
  BLOCKED_EVENT_TITLE,
  type FlywheelRun,
  flywheelThreadKey,
} from "@t3tools/shared/flywheel/run";
export * from "@t3tools/shared/flywheel/run";
import { applyAction } from "@t3tools/shared/flywheel/actions";
import { blockedByLead } from "@t3tools/shared/flywheel/desktopMarker";
import { serverEnvironment } from "../state/server";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { toastManager } from "../components/ui/toast";

interface FlywheelState {
  readonly legacy: Readonly<Record<string, FlywheelRun>>;
  /** Defaults this browser kept before they moved to each environment's server. */
  readonly legacyConfig: Required<FlywheelConfig> | null;
  readonly importedEnvironments: readonly string[];
  readonly preferences: Readonly<Record<string, EnvironmentFlywheelPreferences>>;
  /** Runs on the server's machine, so it belongs to the next send only and is never saved. */
  readonly verificationCommands: Readonly<Partial<Record<EnvironmentId, string>>>;
  /** Flywheel shapes the next message sent from any composer. */
  readonly armed: boolean;
  readonly runs: Readonly<Record<string, FlywheelRun>>;
  readonly setArmed: (armed: boolean) => void;
  readonly putRun: (run: FlywheelRun) => void;
  readonly updateRun: (threadKey: string, update: (run: FlywheelRun) => FlywheelRun) => void;
  readonly removeRun: (threadKey: string) => void;
}

const isFlywheelError = Schema.is(FlywheelError);
const STORAGE_KEY = "flywheel:v1";
const MAX_ENDED_RUNS = 20;

const SAVE_DELAY_MS = 300;

interface PersistedFlywheelState {
  readonly config?: FlywheelConfig;
  readonly importedEnvironments?: readonly string[];
  readonly armed?: boolean;
  readonly runs?: Readonly<Record<string, FlywheelRun>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function legacyDefaults(stored: FlywheelConfig) {
  const defaults = savedConfig(stored);
  // Configs saved before the spend cap kept the old 20% session reserve default.
  const oldDefault = stored.maxQuotaSpend === undefined && defaults.reserves.sessionPercent === 20;
  return oldDefault
    ? {
        ...defaults,
        reserves: {
          ...defaults.reserves,
          sessionPercent: DEFAULT_FLYWHEEL_CONFIG.reserves.sessionPercent,
        },
      }
    : defaults;
}

const RUN_STATUSES: ReadonlySet<unknown> = new Set([
  "running",
  "paused",
  "awaitingApproval",
  "ended",
]);

/** Stored runs are untrusted: drop any entry the watcher or panel could not render. */
function isStoredRun(value: unknown): value is FlywheelRun {
  return (
    isRecord(value) &&
    typeof value.threadKey === "string" &&
    typeof value.environmentId === "string" &&
    typeof value.threadId === "string" &&
    typeof value.objective === "string" &&
    typeof value.startedAt === "number" &&
    typeof value.iteration === "number" &&
    typeof value.maxIterations === "number" &&
    RUN_STATUSES.has(value.status) &&
    isRecord(value.lead) &&
    isRecord(value.originalLead) &&
    Array.isArray(value.handledMessageIds) &&
    Array.isArray(value.events) &&
    Array.isArray(value.decisions)
  );
}

/** Keeps every live run and only the newest ended ones. */
function pruneRuns(runs: Readonly<Record<string, FlywheelRun>>): Record<string, FlywheelRun> {
  const ended = Object.values(runs)
    .filter((run) => run.status === "ended")
    .toSorted((a, b) => b.startedAt - a.startedAt)
    .slice(MAX_ENDED_RUNS);
  if (ended.length === 0) return { ...runs };
  const drop = new Set(ended.map((run) => run.threadKey));
  return Object.fromEntries(Object.entries(runs).filter(([key]) => !drop.has(key)));
}

export const useFlywheelStore = create<FlywheelState>()(
  persist(
    (set) => ({
      legacyConfig: null,
      importedEnvironments: [],
      preferences: {},
      verificationCommands: {},
      armed: false,
      runs: {},
      legacy: {},
      setArmed: (armed) => set({ armed }),
      putRun: (run) =>
        set((state) => ({ runs: pruneRuns({ ...state.runs, [run.threadKey]: run }) })),
      updateRun: (threadKey, update) =>
        set((state) => {
          const run = state.runs[threadKey];
          return run ? { runs: { ...state.runs, [threadKey]: update(run) } } : {};
        }),
      removeRun: (threadKey) =>
        set((state) => {
          const { [threadKey]: _removed, ...runs } = state.runs;
          return { runs };
        }),
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state): PersistedFlywheelState => ({
        ...(state.legacyConfig ? { config: state.legacyConfig } : {}),
        importedEnvironments: state.importedEnvironments,
        armed: state.armed,
        runs: state.legacy,
      }),
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as PersistedFlywheelState;
        return {
          ...current,
          legacyConfig: isRecord(stored.config) ? legacyDefaults(stored.config) : null,
          importedEnvironments: Array.isArray(stored.importedEnvironments)
            ? stored.importedEnvironments.filter((id) => typeof id === "string")
            : [],
          armed: stored.armed === true,
          legacy: isRecord(stored.runs)
            ? pruneRuns(
                Object.fromEntries(
                  Object.entries(stored.runs)
                    .filter(([key, run]) => isStoredRun(run) && run.threadKey === key)
                    .map(([key, run]) => [
                      key,
                      {
                        ...run,
                        config: {
                          ...decodeFlywheelConfig(run.config ?? stored.config),
                          verificationCommand: "",
                        },
                      },
                    ]),
                ),
              )
            : {},
        };
      },
    },
  ),
);

export function isBlockedByLead(run: Pick<FlywheelRun, "status" | "events">): boolean {
  return blockedByLead(run);
}

export function hasUserReplyAfterBlock(
  run: Pick<FlywheelRun, "status" | "events" | "handledMessageIds">,
  messages: readonly {
    readonly id: string;
    readonly role: string;
    readonly createdBy: string;
    readonly createdAt: DateTime.DateTime;
    readonly idleCompaction?: string | undefined;
  }[],
): boolean {
  if (!isBlockedByLead(run)) return false;
  const blockedEvent = run.events.find((event) => event.title === BLOCKED_EVENT_TITLE);
  if (!blockedEvent) return false;
  const isUserReply = (message: (typeof messages)[number]) =>
    message.role === "user" && message.createdBy === "user" && !message.idleCompaction;
  const handledId = run.handledMessageIds[0];
  if (handledId) {
    const handledIndex = messages.findIndex((message) => message.id === handledId);
    if (handledIndex >= 0) return messages.slice(handledIndex + 1).some(isUserReply);
  }
  return messages.some(
    (message) =>
      isUserReply(message) && DateTime.toEpochMillis(message.createdAt) >= blockedEvent.at,
  );
}

export function setPausedLead(threadKey: string, lead: ModelSelection) {
  const run = useFlywheelStore.getState().runs[threadKey];
  if (run?.status === "paused" && !sameLead(run.lead, lead))
    void sendAction(run, { type: "lead", lead });
}
export function useFlywheelRun(threadKey: string | null) {
  return useFlywheelStore((state) => (threadKey === null ? null : (state.runs[threadKey] ?? null)));
}

export function flywheelConfigFor(environmentId: EnvironmentId) {
  const state = useFlywheelStore.getState();
  return effectiveFlywheelConfig(
    state.preferences[environmentId],
    state.verificationCommands[environmentId] ?? "",
  );
}

/** The environment's defaults for new sessions, with this browser's unsaved edits on top. */
export function useFlywheelConfig(environmentId: EnvironmentId) {
  const entry = useFlywheelStore((state) => state.preferences[environmentId]);
  const verificationCommand = useFlywheelStore(
    (state) => state.verificationCommands[environmentId] ?? "",
  );
  return effectiveFlywheelConfig(entry, verificationCommand);
}

export function useFlywheelPreferencesLoaded(environmentId: EnvironmentId) {
  return useFlywheelStore((state) => state.preferences[environmentId]?.server !== undefined);
}

export function clearVerificationCommand(environmentId: EnvironmentId, consumed: string) {
  const { verificationCommands } = useFlywheelStore.getState();
  if (!consumed || verificationCommands[environmentId] !== consumed) return;
  const remaining = { ...verificationCommands };
  delete remaining[environmentId];
  useFlywheelStore.setState({ verificationCommands: remaining });
}

export function useFlywheelPresets(environmentId: EnvironmentId) {
  const entry = useFlywheelStore((state) => state.preferences[environmentId]);
  return effectiveFlywheelPresets(entry);
}

const saveTimers = new Map<EnvironmentId, ReturnType<typeof setTimeout>>();
const legacyImports = new Map<EnvironmentId, Promise<void>>();

function setEnvironmentPreferences(
  environmentId: EnvironmentId,
  update: (entry: EnvironmentFlywheelPreferences | undefined) => EnvironmentFlywheelPreferences,
) {
  useFlywheelStore.setState((state) => ({
    preferences: {
      ...state.preferences,
      [environmentId]: update(state.preferences[environmentId]),
    },
  }));
}

/** Shows the edit at once; the save waits for a pause so a dragged slider sends one write. */
function setDraft(environmentId: EnvironmentId, draft: FlywheelPreferencesDraft | null) {
  if (!draft) return;
  setEnvironmentPreferences(environmentId, (entry) => ({ ...entry, draft }));
  clearTimeout(saveTimers.get(environmentId));
  saveTimers.set(
    environmentId,
    setTimeout(() => {
      saveTimers.delete(environmentId);
      void savePreferences(environmentId, false);
    }, SAVE_DELAY_MS),
  );
}

async function savePreferences(environmentId: EnvironmentId, imported: boolean) {
  const pendingImport = legacyImports.get(environmentId);
  if (!imported && pendingImport) await pendingImport;
  const entry = useFlywheelStore.getState().preferences[environmentId];
  const draft = entry?.draft;
  if (!draft || entry.server === undefined) return;
  const result = await runAtomCommand(appAtomRegistry, serverEnvironment.setFlywheelPreferences, {
    environmentId,
    input: { preferences: toServerPreferences(draft, entry.server, Date.now(), imported) },
  });
  if (imported && result._tag === "Success") {
    useFlywheelStore.setState((state) => {
      const current = state.preferences[environmentId];
      return {
        importedEnvironments: [...state.importedEnvironments, environmentId],
        // A newer snapshot may already have arrived; then drop the finished import draft so it
        // cannot shadow (and later overwrite) changes another client made meanwhile.
        preferences: current?.server
          ? current.draft === draft
            ? { ...state.preferences, [environmentId]: { ...current, draft: null } }
            : state.preferences
          : {
              ...state.preferences,
              [environmentId]: withServerPreferences(current, result.value),
            },
      };
    });
    return;
  }
  // A newer edit is still waiting to save; the subscription brings the server's answers.
  if (useFlywheelStore.getState().preferences[environmentId]?.draft !== draft) return;
  if (result._tag === "Success")
    return setEnvironmentPreferences(environmentId, (current) =>
      withServerPreferences(current, result.value),
    );
  setEnvironmentPreferences(environmentId, (current) => ({ ...current, draft: null }));
  toastManager.add({
    type: "error",
    title: "Could not save Flywheel settings",
    description: "Check the server connection and permissions.",
  });
}

export function updateFlywheelConfig(
  environmentId: EnvironmentId,
  update: (config: FlywheelConfig) => FlywheelConfig,
) {
  const state = useFlywheelStore.getState();
  const entry = state.preferences[environmentId];
  const previousCommand = state.verificationCommands[environmentId] ?? "";
  const next = update(effectiveFlywheelConfig(entry, previousCommand));
  const verificationCommand = next.verificationCommand ?? "";
  if (verificationCommand !== previousCommand)
    useFlywheelStore.setState({
      verificationCommands: { ...state.verificationCommands, [environmentId]: verificationCommand },
    });
  setDraft(environmentId, withConfigEdit(entry, next));
}

export function applyPreset(environmentId: EnvironmentId, preset: FlywheelPreset) {
  updateFlywheelConfig(environmentId, (config) => applyFlywheelPreset(config, preset));
}

export function saveFlywheelPreset(environmentId: EnvironmentId, name: string) {
  const entry = useFlywheelStore.getState().preferences[environmentId];
  const preset = presetFromConfig(name, effectiveFlywheelConfig(entry, ""));
  setDraft(
    environmentId,
    withPresetsEdit(entry, withPreset(effectiveFlywheelPresets(entry), preset)),
  );
}

export function deleteFlywheelPreset(environmentId: EnvironmentId, id: string) {
  const entry = useFlywheelStore.getState().preferences[environmentId];
  setDraft(
    environmentId,
    withPresetsEdit(
      entry,
      effectiveFlywheelPresets(entry).filter((preset) => preset.id !== id),
    ),
  );
}

export function receiveFlywheelPreferences(
  environmentId: EnvironmentId,
  server: FlywheelPreferences | null,
) {
  const state = useFlywheelStore.getState();
  setEnvironmentPreferences(environmentId, (entry) => withServerPreferences(entry, server));
  const legacy = state.legacyConfig;
  if (
    !legacy ||
    legacyImports.has(environmentId) ||
    !shouldImportLegacyConfig({
      server,
      legacy,
      importedEnvironments: state.importedEnvironments,
      environmentId,
    }) ||
    !appAtomRegistry.get(serverEnvironment.setFlywheelPreferences.permissionAtom(environmentId))
  )
    return;
  if (!state.preferences[environmentId]?.draft)
    setEnvironmentPreferences(environmentId, (entry) => ({
      ...entry,
      draft: { config: legacy, presets: [] },
    }));
  legacyImports.set(
    environmentId,
    Promise.resolve()
      .then(() => savePreferences(environmentId, true))
      .finally(() => legacyImports.delete(environmentId)),
  );
}

export async function sendAction(run: FlywheelRun, action: FlywheelAction) {
  const store = useFlywheelStore.getState();
  const optimistic = applyAction(run, action);
  if (action.type === "start" || optimistic !== run) store.putRun(optimistic);
  const result = await runAtomCommand(appAtomRegistry, serverEnvironment.mutateFlywheel, {
    environmentId: run.environmentId,
    input: { threadId: run.threadId, startedAt: run.startedAt, action },
  });
  if (result._tag === "Failure") {
    const latest = useFlywheelStore.getState();
    if (latest.runs[run.threadKey] === optimistic) {
      if (action.type === "start") latest.removeRun(run.threadKey);
      else latest.putRun(run);
    }
    const cause = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: "Could not update Flywheel",
      description: isFlywheelError(cause)
        ? cause.message
        : "Check the server connection and permissions.",
    });
    return false;
  }
  return true;
}
export function receiveSessions(
  environmentId: EnvironmentId,
  sessions: readonly FlywheelSession[],
) {
  useFlywheelStore.setState((state) => {
    const runs = Object.fromEntries(
      Object.entries(state.runs).filter(([, run]) => run.environmentId !== environmentId),
    );
    for (const session of sessions) {
      const key = flywheelThreadKey(environmentId, session.threadId);
      const previous = state.runs[key];
      runs[key] = {
        ...session,
        environmentId,
        threadKey: key,
        ...(previous?.startedAt === session.startedAt
          ? { panelOpen: previous.panelOpen, detailsCollapsed: previous.detailsCollapsed ?? false }
          : {}),
      };
    }
    return { runs };
  });
}
