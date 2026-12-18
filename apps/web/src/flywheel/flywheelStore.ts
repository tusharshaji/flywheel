import type {
  ModelSelection,
  FlywheelAction,
  EnvironmentId,
  FlywheelSession,
} from "@t3tools/contracts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  decodeFlywheelConfig,
  sameLead,
  DEFAULT_FLYWHEEL_CONFIG,
  type FlywheelConfig,
} from "./flywheelModel";
import { type FlywheelRun, flywheelThreadKey } from "@t3tools/shared/flywheel/run";
export * from "@t3tools/shared/flywheel/run";
import { applyAction } from "@t3tools/shared/flywheel/actions";
import { serverEnvironment } from "../state/server";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { toastManager } from "../components/ui/toast";

interface FlywheelState {
  readonly legacy: Readonly<Record<string, FlywheelRun>>;
  readonly config: FlywheelConfig;
  /** Flywheel shapes the next message sent from any composer. */
  readonly armed: boolean;
  readonly runs: Readonly<Record<string, FlywheelRun>>;
  readonly setConfig: (update: (config: FlywheelConfig) => FlywheelConfig) => void;
  readonly setArmed: (armed: boolean) => void;
  readonly putRun: (run: FlywheelRun) => void;
  readonly updateRun: (threadKey: string, update: (run: FlywheelRun) => FlywheelRun) => void;
  readonly removeRun: (threadKey: string) => void;
}

const STORAGE_KEY = "flywheel:v1";
const MAX_ENDED_RUNS = 20;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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
      config: DEFAULT_FLYWHEEL_CONFIG,
      armed: false,
      runs: {},
      legacy: {},
      setConfig: (update) => set((state) => ({ config: update(state.config) })),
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
      partialize: (state) => ({
        config: { ...state.config, verificationCommand: "" },
        armed: state.armed,
        runs: state.legacy,
      }),
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as Partial<FlywheelState>;
        const defaults = decodeFlywheelConfig(stored.config);
        const oldDefault =
          stored.config?.maxQuotaSpend === undefined && defaults.reserves.sessionPercent === 20;
        return {
          ...current,
          config: {
            ...defaults,
            reserves: oldDefault
              ? {
                  ...defaults.reserves,
                  sessionPercent: DEFAULT_FLYWHEEL_CONFIG.reserves.sessionPercent,
                }
              : defaults.reserves,
            verificationCommand: "",
          },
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

export function setPausedLead(threadKey: string, lead: ModelSelection) {
  const run = useFlywheelStore.getState().runs[threadKey];
  if (run?.status === "paused" && !sameLead(run.lead, lead))
    void sendAction(run, { type: "lead", lead });
}
export function useFlywheelRun(threadKey: string | null) {
  return useFlywheelStore((state) => (threadKey === null ? null : (state.runs[threadKey] ?? null)));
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
    toastManager.add({
      type: "error",
      title: "Could not update Flywheel",
      description: "Check the server connection and permissions.",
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
