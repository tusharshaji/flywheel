import type { EnvironmentId, ModelSelection, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  decodeFlywheelConfig,
  DEFAULT_FLYWHEEL_CONFIG,
  type FlywheelConfig,
  type FlywheelDecision,
  type FlywheelProfileId,
} from "./flywheelModel";

export type FlywheelRunStatus = "running" | "paused" | "awaitingApproval" | "ended";

export interface FlywheelRunEvent {
  readonly at: number;
  readonly iteration: number;
  readonly title: string;
  readonly detail: string | null;
}

export interface FlywheelRunDecision extends FlywheelDecision {
  readonly at: number;
  readonly iteration: number;
}

export interface FlywheelRun {
  readonly threadKey: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly objective: string;
  readonly profile: FlywheelProfileId;
  readonly startedAt: number;
  /** Null runs until the lead reports the objective complete. */
  readonly deadlineAt: number | null;
  readonly maxIterations: number;
  readonly iteration: number;
  readonly status: FlywheelRunStatus;
  readonly statusDetail: string | null;
  /** What the lead runs on now; differs from `originalLead` after a reserve switch. */
  readonly lead: ModelSelection;
  readonly originalLead: ModelSelection;
  readonly pendingSwitch: ModelSelection | null;
  readonly lowEffort: boolean;
  /** Set by Resume or an approved switch: send the next iteration without a new reply. */
  readonly resumeRequested?: boolean;
  /** Assistant messages already acted on, so a re-render never sends twice. */
  readonly handledMessageIds: readonly string[];
  readonly events: readonly FlywheelRunEvent[];
  readonly decisions: readonly FlywheelRunDecision[];
  readonly panelOpen: boolean;
}

interface FlywheelState {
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

const MAX_EVENTS = 200;
const MAX_HANDLED = 50;

export function flywheelThreadKey(environmentId: string, threadId: string) {
  return `${environmentId}:${threadId}`;
}

export function withEvent(
  run: FlywheelRun,
  title: string,
  detail: string | null = null,
): FlywheelRun {
  return {
    ...run,
    events: [{ at: Date.now(), iteration: run.iteration, title, detail }, ...run.events].slice(
      0,
      MAX_EVENTS,
    ),
  };
}

export function withHandled(run: FlywheelRun, messageId: string): FlywheelRun {
  return { ...run, handledMessageIds: [messageId, ...run.handledMessageIds].slice(0, MAX_HANDLED) };
}

export function withDecisions(
  run: FlywheelRun,
  decisions: readonly FlywheelDecision[],
): FlywheelRun {
  if (decisions.length === 0) return run;
  const at = Date.now();
  return {
    ...run,
    decisions: [
      ...decisions.map((decision) => ({ ...decision, at, iteration: run.iteration })).reverse(),
      ...run.decisions,
    ].slice(0, MAX_EVENTS),
  };
}

export const useFlywheelStore = create<FlywheelState>()(
  persist(
    (set) => ({
      config: DEFAULT_FLYWHEEL_CONFIG,
      armed: false,
      runs: {},
      setConfig: (update) => set((state) => ({ config: update(state.config) })),
      setArmed: (armed) => set({ armed }),
      putRun: (run) => set((state) => ({ runs: { ...state.runs, [run.threadKey]: run } })),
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
      name: "flywheel:v1",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ config: state.config, armed: state.armed, runs: state.runs }),
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as Partial<FlywheelState>;
        return {
          ...current,
          config: decodeFlywheelConfig(stored.config),
          armed: stored.armed === true,
          runs: typeof stored.runs === "object" && stored.runs !== null ? stored.runs : {},
        };
      },
    },
  ),
);

export function useFlywheelRun(threadKey: string | null) {
  return useFlywheelStore((state) => (threadKey === null ? null : (state.runs[threadKey] ?? null)));
}
