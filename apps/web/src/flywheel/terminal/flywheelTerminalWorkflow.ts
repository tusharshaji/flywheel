import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { FlywheelRun } from "../flywheelStore";

export type WorkflowStyleId =
  | "fullStack"
  | "frontend"
  | "backend"
  | "debugging"
  | "research"
  | "review"
  | "writing";

export interface WorkflowStyleDefinition {
  readonly id: WorkflowStyleId;
  readonly label: string;
  readonly defaultSubsections: ReadonlyArray<string>;
}

export const WORKFLOW_STYLES: ReadonlyArray<WorkflowStyleDefinition> = [
  {
    id: "fullStack",
    label: "full stack",
    defaultSubsections: ["design", "backend", "frontend", "verify", "review"],
  },
  {
    id: "frontend",
    label: "frontend",
    defaultSubsections: ["layout", "components", "qa", "review"],
  },
  {
    id: "backend",
    label: "backend",
    defaultSubsections: ["contracts", "services", "tests", "review"],
  },
  {
    id: "debugging",
    label: "debugging",
    defaultSubsections: ["reproduce", "root cause", "fix", "verify"],
  },
  {
    id: "research",
    label: "research",
    defaultSubsections: ["gather", "compare", "synthesize", "check"],
  },
  {
    id: "review",
    label: "review",
    defaultSubsections: ["audit", "edge cases", "risks"],
  },
  {
    id: "writing",
    label: "writing",
    defaultSubsections: ["outline", "draft", "edit"],
  },
];

const VALID_STYLE_IDS: ReadonlySet<string> = new Set(WORKFLOW_STYLES.map((style) => style.id));

export type SubsectionController =
  | { readonly kind: "lead" }
  | { readonly kind: "user" }
  | { readonly kind: "agent"; readonly nodeId: string; readonly label: string }
  | { readonly kind: "provider"; readonly modelSelection: ModelSelection };

export interface TerminalWorkflowSubsection {
  readonly id: string;
  readonly name: string;
  readonly controller: SubsectionController;
}

export interface PendingSubsectionHint {
  readonly title: string;
  readonly subsectionId: string;
}

export interface TaskWorkflowConfig {
  readonly style: WorkflowStyleId;
  readonly subsections: ReadonlyArray<TerminalWorkflowSubsection>;
  /** Explicit nodeId -> subsectionId overrides chosen by the user. */
  readonly assignments: Readonly<Record<string, string>>;
  /** Newest-first pending delegation title hints so newly spawned agents land in the chosen subsection. */
  readonly pendingHints: ReadonlyArray<PendingSubsectionHint>;
  /** Subsection IDs folded into compact single-line headers. */
  readonly collapsedIds: ReadonlyArray<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeController(value: unknown): SubsectionController {
  if (!isRecord(value) || typeof value.kind !== "string") return { kind: "lead" };
  if (value.kind === "lead" || value.kind === "user") return { kind: value.kind };
  if (
    value.kind === "agent" &&
    typeof value.nodeId === "string" &&
    value.nodeId.trim().length > 0 &&
    typeof value.label === "string" &&
    value.label.trim().length > 0
  ) {
    return { kind: "agent", nodeId: value.nodeId, label: value.label };
  }
  if (
    value.kind === "provider" &&
    isRecord(value.modelSelection) &&
    typeof value.modelSelection.instanceId === "string" &&
    typeof value.modelSelection.model === "string"
  ) {
    return {
      kind: "provider",
      modelSelection: value.modelSelection as unknown as ModelSelection,
    };
  }
  return { kind: "lead" };
}

/** Validates persisted workflow configs loaded from localStorage so malformed data can never break layout. */
export function sanitizePersistedWorkflowConfigs(
  raw: unknown,
): Readonly<Record<string, TaskWorkflowConfig>> {
  if (!isRecord(raw)) return {};
  const result: Record<string, TaskWorkflowConfig> = {};
  for (const [threadKey, entry] of Object.entries(raw)) {
    if (!isRecord(entry) || !Array.isArray(entry.subsections)) continue;
    const style: WorkflowStyleId =
      typeof entry.style === "string" && VALID_STYLE_IDS.has(entry.style)
        ? (entry.style as WorkflowStyleId)
        : "fullStack";
    const seenIds = new Set<string>();
    const subsections: TerminalWorkflowSubsection[] = [];
    for (const sub of entry.subsections) {
      if (
        !isRecord(sub) ||
        typeof sub.id !== "string" ||
        !sub.id.trim() ||
        typeof sub.name !== "string" ||
        !sub.name.trim() ||
        seenIds.has(sub.id)
      ) {
        continue;
      }
      seenIds.add(sub.id);
      subsections.push({
        id: sub.id,
        name: sub.name.trim(),
        controller: sanitizeController(sub.controller),
      });
    }
    const assignments: Record<string, string> = {};
    if (isRecord(entry.assignments)) {
      for (const [nodeId, subId] of Object.entries(entry.assignments)) {
        if (typeof subId === "string" && seenIds.has(subId)) {
          assignments[nodeId] = subId;
        }
      }
    }
    const pendingHints: PendingSubsectionHint[] = [];
    if (Array.isArray(entry.pendingHints)) {
      for (const hint of entry.pendingHints) {
        if (
          isRecord(hint) &&
          typeof hint.title === "string" &&
          hint.title.trim() &&
          typeof hint.subsectionId === "string" &&
          seenIds.has(hint.subsectionId)
        ) {
          pendingHints.push({ title: hint.title.trim(), subsectionId: hint.subsectionId });
        }
      }
    } else if (isRecord(entry.pendingTitles)) {
      for (const [title, subId] of Object.entries(entry.pendingTitles)) {
        if (title.trim() && typeof subId === "string" && seenIds.has(subId)) {
          pendingHints.push({ title: title.trim(), subsectionId: subId });
        }
      }
    }
    const collapsedIds = Array.isArray(entry.collapsedIds)
      ? entry.collapsedIds.filter((id): id is string => typeof id === "string" && seenIds.has(id))
      : [];
    result[threadKey] = {
      style,
      subsections,
      assignments,
      pendingHints: pendingHints.slice(-32),
      collapsedIds,
    };
  }
  return result;
}

function slugifySubsection(name: string, index: number): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base ? `sub:${base}` : `sub:lane-${index + 1}`;
}

export function inferWorkflowStyle(
  flywheelRun: FlywheelRun | null,
  rootTitle: string,
): WorkflowStyleId {
  const profile = flywheelRun?.config?.profile;
  if (
    profile === "fullStack" ||
    profile === "frontend" ||
    profile === "backend" ||
    profile === "debugging" ||
    profile === "research" ||
    profile === "review" ||
    profile === "writing"
  ) {
    return profile;
  }
  const haystack = `${rootTitle} ${flywheelRun?.objective ?? ""}`.toLowerCase();
  if (/\b(bug|fix|crash|broken|error|regression|debug|repro)\b/.test(haystack)) {
    return "debugging";
  }
  if (/\b(review|audit|pr|diff|security)\b/.test(haystack)) {
    return "review";
  }
  if (/\b(research|investigate|compare|explore|benchmark|survey)\b/.test(haystack)) {
    return "research";
  }
  if (/\b(write|draft|doc|docs|readme|blog|copy|spec)\b/.test(haystack)) {
    return "writing";
  }
  if (/\b(api|database|sql|server|backend|schema|migration|endpoint)\b/.test(haystack)) {
    return "backend";
  }
  if (/\b(ui|css|layout|design|component|frontend|canvas|button|modal|theme)\b/.test(haystack)) {
    return "frontend";
  }
  return "fullStack";
}

export function createDefaultWorkflowConfig(style: WorkflowStyleId): TaskWorkflowConfig {
  const def = WORKFLOW_STYLES.find((candidate) => candidate.id === style) ?? WORKFLOW_STYLES[0]!;
  return {
    style: def.id,
    subsections: def.defaultSubsections.map((name, index) => ({
      id: slugifySubsection(name, index),
      name,
      controller: { kind: "lead" },
    })),
    assignments: {},
    pendingHints: [],
    collapsedIds: [],
  };
}

const SUBSECTION_KEYWORDS: ReadonlyArray<{
  readonly names: ReadonlyArray<string>;
  readonly pattern: RegExp;
}> = [
  {
    names: ["review", "audit", "risks", "check"],
    pattern: /\b(review|reviewer|audit|risk|security|check|critique|inspect)\b/i,
  },
  {
    names: ["verify", "tests", "qa", "edge cases"],
    pattern: /\b(test|tests|qa|quality|verify|verification|e2e|spec|edge case)\b/i,
  },
  {
    names: ["frontend", "ui", "components", "layout", "design"],
    pattern: /\b(ui|ux|frontend|component|layout|design|css|style|view|canvas|modal|page)\b/i,
  },
  {
    names: ["backend", "services", "contracts", "api"],
    pattern: /\b(backend|server|service|api|contract|rpc|ws|db|database|sql|store)\b/i,
  },
  {
    names: ["reproduce", "root cause", "fix"],
    pattern: /\b(repro|reproduce|trace|root cause|diagnose|fix|patch|debug)\b/i,
  },
  {
    names: ["gather", "compare", "synthesize"],
    pattern: /\b(research|gather|search|source|compare|benchmark|synth|summary|report)\b/i,
  },
  {
    names: ["outline", "draft", "edit"],
    pattern: /\b(outline|draft|write|edit|copy|doc|proofread)\b/i,
  },
];

/** Matches a top-level subagent to the most fitting subsection in the task's workflow. */
export function resolveAgentSubsectionId(
  node: { readonly id: string; readonly role: string; readonly title: string },
  config: TaskWorkflowConfig,
): string | null {
  if (config.subsections.length === 0) return null;
  const validIds = new Set(config.subsections.map((sub) => sub.id));

  // 1. Explicit user assignment.
  const explicit = config.assignments[node.id];
  if (explicit && validIds.has(explicit)) return explicit;

  // 2. Pending title hint recorded when the user spawned from a specific subsection (newest first).
  const normalizedTitle = node.title.trim().toLowerCase();
  const normalizedCombined = `${node.role.trim().toLowerCase()}: ${normalizedTitle}`;
  for (let i = config.pendingHints.length - 1; i >= 0; i -= 1) {
    const hint = config.pendingHints[i]!;
    if (!validIds.has(hint.subsectionId)) continue;
    const lowerHint = hint.title.trim().toLowerCase();
    if (lowerHint === normalizedTitle || lowerHint === normalizedCombined) {
      return hint.subsectionId;
    }
  }

  // 3. Direct role/name match against subsection names.
  const roleLower = node.role.trim().toLowerCase();
  const exactRole = config.subsections.find(
    (sub) =>
      sub.name.trim().toLowerCase() === roleLower ||
      roleLower.includes(sub.name.trim().toLowerCase()),
  );
  if (exactRole) return exactRole.id;

  // 4. Semantic keyword matching against subsection names.
  const haystack = `${node.role} ${node.title}`;
  for (const rule of SUBSECTION_KEYWORDS) {
    if (!rule.pattern.test(haystack)) continue;
    const matchingSub = config.subsections.find((sub) =>
      rule.names.includes(sub.name.trim().toLowerCase()),
    );
    if (matchingSub) return matchingSub.id;
  }

  // 5. Fallback to first subsection so every agent stays visibly wired into the workflow home.
  return config.subsections[0]?.id ?? null;
}

export function formatControllerLabel(
  controller: SubsectionController,
  describeProvider: (selection: ModelSelection) => string,
  labels: { readonly lead: string; readonly user: string } = { lead: "lead", user: "you" },
): string {
  switch (controller.kind) {
    case "lead":
      return labels.lead;
    case "user":
      return labels.user;
    case "agent":
      return controller.label.toLowerCase();
    case "provider":
      return describeProvider(controller.modelSelection);
  }
}

interface TerminalWorkflowStoreState {
  readonly configs: Readonly<Record<string, TaskWorkflowConfig>>;
  readonly setStyle: (threadKey: string, style: WorkflowStyleId) => void;
  readonly addSubsection: (
    threadKey: string,
    name: string,
    controller: SubsectionController,
    fallbackStyle: WorkflowStyleId,
  ) => string;
  readonly updateSubsection: (
    threadKey: string,
    subsectionId: string,
    patch: { readonly name?: string; readonly controller?: SubsectionController },
    fallbackStyle: WorkflowStyleId,
  ) => void;
  readonly removeSubsection: (
    threadKey: string,
    subsectionId: string,
    fallbackStyle: WorkflowStyleId,
  ) => void;
  readonly assignNodeToSubsection: (
    threadKey: string,
    nodeId: string,
    subsectionId: string,
    fallbackStyle: WorkflowStyleId,
  ) => void;
  readonly recordPendingSubsection: (
    threadKey: string,
    title: string,
    subsectionId: string,
    fallbackStyle: WorkflowStyleId,
  ) => void;
  readonly toggleSubsectionCollapsed: (
    threadKey: string,
    subsectionId: string,
    fallbackStyle: WorkflowStyleId,
  ) => void;
}

const STORAGE_KEY = "flywheel-terminal-workflow:v1";

function ensureConfig(
  configs: Readonly<Record<string, TaskWorkflowConfig>>,
  threadKey: string,
  fallbackStyle: WorkflowStyleId,
): TaskWorkflowConfig {
  return configs[threadKey] ?? createDefaultWorkflowConfig(fallbackStyle);
}

export const useTerminalWorkflowStore = create<TerminalWorkflowStoreState>()(
  persist(
    (set) => ({
      configs: {},
      setStyle: (threadKey, style) => {
        set((state) => {
          const prev = state.configs[threadKey];
          const next = createDefaultWorkflowConfig(style);
          if (!prev) {
            return { configs: { ...state.configs, [threadKey]: next } };
          }
          // Preserve controllers, collapsed state, and explicit assignments when subsection names overlap.
          const prevByName = new Map(
            prev.subsections.map((sub) => [sub.name.trim().toLowerCase(), sub]),
          );
          const idRemap = new Map<string, string>();
          const mergedSubsections = next.subsections.map((sub) => {
            const match = prevByName.get(sub.name.trim().toLowerCase());
            if (match) {
              idRemap.set(match.id, sub.id);
              return { ...sub, controller: match.controller };
            }
            return sub;
          });
          const remappedAssignments: Record<string, string> = {};
          for (const [nodeId, oldSubId] of Object.entries(prev.assignments)) {
            const mapped = idRemap.get(oldSubId);
            if (mapped) remappedAssignments[nodeId] = mapped;
          }
          const remappedCollapsed = prev.collapsedIds
            .map((oldId) => idRemap.get(oldId))
            .filter((id): id is string => id !== undefined);
          return {
            configs: {
              ...state.configs,
              [threadKey]: {
                ...next,
                subsections: mergedSubsections,
                assignments: remappedAssignments,
                collapsedIds: remappedCollapsed,
              },
            },
          };
        });
      },
      addSubsection: (threadKey, name, controller, fallbackStyle) => {
        const cleanName = name.trim() || "subsection";
        let createdId = "";
        set((state) => {
          const current = ensureConfig(state.configs, threadKey, fallbackStyle);
          const baseId = slugifySubsection(cleanName, current.subsections.length);
          let id = baseId;
          let suffix = 2;
          while (current.subsections.some((sub) => sub.id === id)) {
            id = `${baseId}-${suffix}`;
            suffix += 1;
          }
          createdId = id;
          return {
            configs: {
              ...state.configs,
              [threadKey]: {
                ...current,
                subsections: [...current.subsections, { id, name: cleanName, controller }],
              },
            },
          };
        });
        return createdId;
      },
      updateSubsection: (threadKey, subsectionId, patch, fallbackStyle) => {
        set((state) => {
          const current = ensureConfig(state.configs, threadKey, fallbackStyle);
          return {
            configs: {
              ...state.configs,
              [threadKey]: {
                ...current,
                subsections: current.subsections.map((sub) =>
                  sub.id === subsectionId
                    ? {
                        ...sub,
                        ...(patch.name !== undefined && patch.name.trim()
                          ? { name: patch.name.trim() }
                          : {}),
                        ...(patch.controller !== undefined ? { controller: patch.controller } : {}),
                      }
                    : sub,
                ),
              },
            },
          };
        });
      },
      removeSubsection: (threadKey, subsectionId, fallbackStyle) => {
        set((state) => {
          const current = ensureConfig(state.configs, threadKey, fallbackStyle);
          const remaining = current.subsections.filter((sub) => sub.id !== subsectionId);
          const nextAssignments = Object.fromEntries(
            Object.entries(current.assignments).filter(([, target]) => target !== subsectionId),
          );
          const nextHints = current.pendingHints.filter(
            (hint) => hint.subsectionId !== subsectionId,
          );
          const nextCollapsed = current.collapsedIds.filter((id) => id !== subsectionId);
          return {
            configs: {
              ...state.configs,
              [threadKey]: {
                ...current,
                subsections: remaining,
                assignments: nextAssignments,
                pendingHints: nextHints,
                collapsedIds: nextCollapsed,
              },
            },
          };
        });
      },
      assignNodeToSubsection: (threadKey, nodeId, subsectionId, fallbackStyle) => {
        set((state) => {
          const current = ensureConfig(state.configs, threadKey, fallbackStyle);
          if (!current.subsections.some((sub) => sub.id === subsectionId)) return state;
          return {
            configs: {
              ...state.configs,
              [threadKey]: {
                ...current,
                assignments: {
                  ...current.assignments,
                  [nodeId]: subsectionId,
                },
              },
            },
          };
        });
      },
      recordPendingSubsection: (threadKey, title, subsectionId, fallbackStyle) => {
        const cleanTitle = title.trim();
        if (!cleanTitle) return;
        set((state) => {
          const current = ensureConfig(state.configs, threadKey, fallbackStyle);
          const nextHints = [
            ...current.pendingHints.slice(-31),
            { title: cleanTitle, subsectionId },
          ];
          return {
            configs: {
              ...state.configs,
              [threadKey]: {
                ...current,
                pendingHints: nextHints,
              },
            },
          };
        });
      },
      toggleSubsectionCollapsed: (threadKey, subsectionId, fallbackStyle) => {
        set((state) => {
          const current = ensureConfig(state.configs, threadKey, fallbackStyle);
          const prev = current.collapsedIds;
          const next = prev.includes(subsectionId)
            ? prev.filter((id) => id !== subsectionId)
            : [...prev, subsectionId];
          return {
            configs: {
              ...state.configs,
              [threadKey]: {
                ...current,
                collapsedIds: next,
              },
            },
          };
        });
      },
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ configs: state.configs }),
      merge: (persistedState, currentState) => {
        const persisted = isRecord(persistedState) ? persistedState : {};
        return {
          ...currentState,
          configs: sanitizePersistedWorkflowConfigs(persisted.configs),
        };
      },
    },
  ),
);

export function controllerInstanceId(controller: SubsectionController): ProviderInstanceId | null {
  return controller.kind === "provider" ? controller.modelSelection.instanceId : null;
}

export function controllerModelSlug(controller: SubsectionController): string | null {
  return controller.kind === "provider" ? controller.modelSelection.model : null;
}
