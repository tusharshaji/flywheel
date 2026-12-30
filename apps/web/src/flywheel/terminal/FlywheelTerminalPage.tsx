import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  type ProviderInstanceId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useOpenThreadFamily } from "~/components/ThreadRouteView";
import { useNavigateToMainApp } from "~/components/sidebar/mainAppLocation";
import { SidebarInset } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { deriveProviderInstanceEntries } from "~/providerInstances";
import {
  useDescendantSubagentShells,
  useQuietThreadProjection,
  useQuietThreadShells,
} from "~/state/entities";
import { useEnvironmentProviders, useEnvironments } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";
import { buildThreadRouteParams } from "~/threadRoutes";
import { flywheelThreadKey, useFlywheelStore, type FlywheelRun } from "../flywheelStore";
import { FlywheelTerminalAttachModal } from "./FlywheelTerminalAttachModal";
import { FlywheelTerminalCanvas } from "./FlywheelTerminalCanvas";
import {
  buildTaskTree,
  layoutTerminalForest,
  layoutWorkflowHome,
  threadNodeId,
  type TerminalMapNode,
} from "./flywheelTerminalGraph";
import { FlywheelTerminalInspector } from "./FlywheelTerminalInspector";
import { FlywheelTerminalSubsectionModal } from "./FlywheelTerminalSubsectionModal";
import {
  controllerInstanceId,
  controllerModelSlug,
  createDefaultWorkflowConfig,
  inferWorkflowStyle,
  useTerminalWorkflowStore,
  WORKFLOW_STYLES,
  type TerminalWorkflowSubsection,
  type WorkflowStyleId,
} from "./flywheelTerminalWorkflow";

const EMPTY_SHELLS: ReadonlyArray<OrchestrationV2ThreadShell> = [];
const EMPTY_ENV_THREADS_ATOM = Atom.make<ReadonlyArray<OrchestrationV2ThreadShell>>(EMPTY_SHELLS);

export interface FlywheelTerminalSearch {
  readonly env?: string | undefined;
  readonly thread?: string | undefined;
}

type AttachModalState =
  | {
      readonly kind: "delegate";
      readonly targetNode: TerminalMapNode;
      readonly initialInstanceId: ProviderInstanceId | null;
      readonly initialModel?: string | null;
      readonly strictProvider?: boolean;
      readonly subsection?: TerminalWorkflowSubsection | null;
    }
  | {
      readonly kind: "new_task";
      readonly environmentId: EnvironmentId;
      readonly initialInstanceId: ProviderInstanceId | null;
    };

type SubsectionModalState =
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly subsection: TerminalWorkflowSubsection };

/** Collects true subagent descendants for one root without including forks or unrelated trees. */
function collectSubagentDescendants(
  rootId: ThreadId,
  allShells: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlyArray<OrchestrationV2ThreadShell> {
  const byParent = new Map<ThreadId, OrchestrationV2ThreadShell[]>();
  for (const shell of allShells) {
    if (shell.lineage.relationshipToParent !== "subagent") continue;
    const parentId = shell.lineage.parentThreadId;
    if (parentId === null) continue;
    const list = byParent.get(parentId);
    if (list) list.push(shell);
    else byParent.set(parentId, [shell]);
  }
  const result: OrchestrationV2ThreadShell[] = [];
  const seen = new Set<ThreadId>([rootId]);
  const queue: ThreadId[] = [rootId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const child of byParent.get(current) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      result.push(child);
      queue.push(child.id);
    }
  }
  return result;
}

export function FlywheelTerminalPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const search = useSearch({ from: "/_chat/flywheel-terminal" });
  const { environments } = useEnvironments();
  const visibleShells = useQuietThreadShells(false);
  const flywheelRuns = useFlywheelStore((state) => state.runs);
  const providersByEnvironment = useEnvironmentProviders();
  const workflowConfigs = useTerminalWorkflowStore((state) => state.configs);
  const setWorkflowStyle = useTerminalWorkflowStore((state) => state.setStyle);
  const addWorkflowSubsection = useTerminalWorkflowStore((state) => state.addSubsection);
  const updateWorkflowSubsection = useTerminalWorkflowStore((state) => state.updateSubsection);
  const removeWorkflowSubsection = useTerminalWorkflowStore((state) => state.removeSubsection);
  const assignNodeToSubsection = useTerminalWorkflowStore((state) => state.assignNodeToSubsection);
  const recordPendingSubsection = useTerminalWorkflowStore(
    (state) => state.recordPendingSubsection,
  );
  const toggleSubsectionCollapsed = useTerminalWorkflowStore(
    (state) => state.toggleSubsectionCollapsed,
  );

  const [viewMode, setViewMode] = useState<"focused" | "all">("focused");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [inspectorMaximized, setInspectorMaximized] = useState(false);
  const [attachModal, setAttachModal] = useState<AttachModalState | null>(null);
  const [subsectionModal, setSubsectionModal] = useState<SubsectionModalState | null>(null);
  const [fitRequestKey, setFitRequestKey] = useState(0);

  const topLevelShells = visibleShells
    .filter(
      (shell) =>
        shell.source.archivedAt === null &&
        shell.source.lineage.relationshipToParent !== "subagent",
    )
    .toSorted((left, right) => {
      const leftRun = flywheelRuns[flywheelThreadKey(left.environmentId, left.id)];
      const rightRun = flywheelRuns[flywheelThreadKey(right.environmentId, right.id)];
      const leftLiveFw = leftRun && leftRun.status !== "ended" ? 1 : 0;
      const rightLiveFw = rightRun && rightRun.status !== "ended" ? 1 : 0;
      if (leftLiveFw !== rightLiveFw) return rightLiveFw - leftLiveFw;
      const leftActive = left.source.activeRunId !== null ? 1 : 0;
      const rightActive = right.source.activeRunId !== null ? 1 : 0;
      if (leftActive !== rightActive) return rightActive - leftActive;
      return (
        DateTime.toEpochMillis(right.source.updatedAt) -
        DateTime.toEpochMillis(left.source.updatedAt)
      );
    });

  const initialEnvId =
    (search.env as EnvironmentId | undefined) ??
    topLevelShells[0]?.environmentId ??
    environments[0]?.environmentId ??
    null;

  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(initialEnvId);
  const activeEnvironmentId =
    selectedEnvId ?? topLevelShells[0]?.environmentId ?? environments[0]?.environmentId ?? null;

  const envTopLevelShells = topLevelShells.filter(
    (shell) => activeEnvironmentId === null || shell.environmentId === activeEnvironmentId,
  );
  const requestedThreadMissing =
    typeof search.thread === "string" &&
    search.thread.length > 0 &&
    !envTopLevelShells.some((shell) => shell.id === search.thread);
  const defaultRootShell =
    (search.thread ? envTopLevelShells.find((shell) => shell.id === search.thread) : undefined) ??
    envTopLevelShells[0] ??
    null;

  const [focusedThreadId, setFocusedThreadId] = useState<ThreadId | null>(
    defaultRootShell?.id ?? null,
  );
  const effectiveRootShell =
    (focusedThreadId !== null
      ? envTopLevelShells.find((shell) => shell.id === focusedThreadId)
      : undefined) ?? defaultRootShell;

  const focusedRef =
    effectiveRootShell !== null
      ? scopeThreadRef(effectiveRootShell.environmentId, effectiveRootShell.id)
      : null;

  // Mount the focused task's family into the shell registry so settled nested subagents survive reloads.
  useOpenThreadFamily(focusedRef, true);
  // Use quiet projection for graph topology so streamed text tokens don't rebuild the network.
  const focusedProjection = useQuietThreadProjection(focusedRef)?.projection ?? null;
  const focusedDescendants = useDescendantSubagentShells(focusedRef);

  // Only subscribe to the full environment shell list when "all tasks" forest view is active.
  const allEnvShells = useAtomValue(
    viewMode === "all" && activeEnvironmentId !== null
      ? environmentThreadShells.environmentThreadsAtom(activeEnvironmentId)
      : EMPTY_ENV_THREADS_ATOM,
  );

  const providers = (
    activeEnvironmentId !== null ? (providersByEnvironment.get(activeEnvironmentId) ?? []) : []
  ) as ServerProvider[];
  const entries = deriveProviderInstanceEntries(providers);
  const canOperate = useEnvironmentScope(activeEnvironmentId, AuthOrchestrationOperateScope);

  const focusedFlywheelRun =
    effectiveRootShell !== null
      ? (flywheelRuns[flywheelThreadKey(effectiveRootShell.environmentId, effectiveRootShell.id)] ??
        null)
      : null;
  const focusedThreadKey =
    effectiveRootShell !== null
      ? flywheelThreadKey(effectiveRootShell.environmentId, effectiveRootShell.id)
      : null;
  const inferredStyle = inferWorkflowStyle(
    focusedFlywheelRun,
    effectiveRootShell?.source.title ?? "",
  );
  const activeWorkflowConfig =
    focusedThreadKey !== null
      ? (workflowConfigs[focusedThreadKey] ?? createDefaultWorkflowConfig(inferredStyle))
      : null;

  const focusedTree =
    effectiveRootShell !== null
      ? buildTaskTree({
          environmentId: effectiveRootShell.environmentId,
          rootShell: effectiveRootShell.source,
          rootProjection: focusedProjection,
          flywheelRun: focusedFlywheelRun,
          descendantShells: focusedDescendants,
        })
      : null;

  const allTrees =
    viewMode === "all"
      ? envTopLevelShells.map((root) => {
          const isFocused = effectiveRootShell?.id === root.id;
          const run: FlywheelRun | null =
            flywheelRuns[flywheelThreadKey(root.environmentId, root.id)] ?? null;
          const descendants: ReadonlyArray<OrchestrationV2ThreadShell> = isFocused
            ? focusedDescendants
            : collectSubagentDescendants(root.id, allEnvShells);
          return buildTaskTree({
            environmentId: root.environmentId,
            rootShell: root.source,
            rootProjection: isFocused ? focusedProjection : null,
            flywheelRun: run,
            descendantShells: descendants,
          });
        })
      : [];

  const layout =
    viewMode === "focused" && focusedTree !== null && activeWorkflowConfig !== null
      ? layoutWorkflowHome(focusedTree, activeWorkflowConfig)
      : layoutTerminalForest(allTrees);

  const selectedLayoutNode =
    selectedNodeId !== null ? (layout.nodeById.get(selectedNodeId) ?? null) : null;
  const selectedNode = selectedLayoutNode?.node ?? null;
  const effectiveMaximized = inspectorMaximized && selectedNode !== null;
  const focusedLeadNode = focusedTree?.roots[0] ?? null;
  const focusedAgents = (focusedTree?.nodes ?? []).filter((node) => node.kind === "subagent");

  const workflowStyleLabel = (styleId: WorkflowStyleId) => {
    switch (styleId) {
      case "fullStack":
        return gt`full stack`;
      case "frontend":
        return gt`frontend`;
      case "backend":
        return gt`backend`;
      case "debugging":
        return gt`debugging`;
      case "research":
        return gt`research`;
      case "review":
        return gt`review`;
      case "writing":
        return gt`writing`;
    }
  };

  const openAttachForSubsection = (subsection: TerminalWorkflowSubsection) => {
    if (!canOperate || focusedLeadNode === null) return;
    let targetNode = focusedLeadNode;
    if (subsection.controller.kind === "agent") {
      const controllerNodeId = subsection.controller.nodeId;
      const controllerAgent = focusedAgents.find((candidate) => candidate.id === controllerNodeId);
      if (!controllerAgent || !controllerAgent.canDelegate) {
        toastManager.add({
          type: "error",
          title: gt`Controller agent is unavailable`,
          description: gt`Choose who controls this subsection before attaching.`,
        });
        setSubsectionModal({ kind: "edit", subsection });
        return;
      }
      targetNode = controllerAgent;
    }
    if (!targetNode.canDelegate) {
      toastManager.add({
        type: "error",
        title: gt`Target task needs an executed run before attaching a subagent`,
      });
      return;
    }
    setAttachModal({
      kind: "delegate",
      targetNode,
      initialInstanceId: controllerInstanceId(subsection.controller),
      initialModel: controllerModelSlug(subsection.controller),
      strictProvider: subsection.controller.kind === "provider",
      subsection,
    });
  };

  const openCreateMenu = () => {
    if (!canOperate) return;
    if (selectedNode !== null && selectedNode.canDelegate) {
      setAttachModal({
        kind: "delegate",
        targetNode: selectedNode,
        initialInstanceId: null,
      });
      return;
    }
    if (activeEnvironmentId !== null) {
      setAttachModal({
        kind: "new_task",
        environmentId: activeEnvironmentId,
        initialInstanceId: null,
      });
    }
  };

  // Keyboard shortcuts: Esc closes/steps out, f fits map, n opens add/attach menu (preserving native Tab navigation).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for network shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (subsectionModal !== null) {
          setSubsectionModal(null);
          return;
        }
        if (attachModal !== null) {
          setAttachModal(null);
          return;
        }
        if (inspectorMaximized) {
          setInspectorMaximized(false);
          return;
        }
        if (selectedNodeId !== null) {
          setSelectedNodeId(null);
        }
        return;
      }
      if (attachModal !== null || subsectionModal !== null) return;
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "n" && canOperate) {
        event.preventDefault();
        if (selectedNode !== null && selectedNode.canDelegate) {
          setAttachModal({
            kind: "delegate",
            targetNode: selectedNode,
            initialInstanceId: null,
          });
        } else if (activeEnvironmentId !== null) {
          setAttachModal({
            kind: "new_task",
            environmentId: activeEnvironmentId,
            initialInstanceId: null,
          });
        }
      } else if (event.key === "f") {
        event.preventDefault();
        setFitRequestKey((count) => count + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeEnvironmentId,
    attachModal,
    canOperate,
    inspectorMaximized,
    selectedNode,
    selectedNodeId,
    subsectionModal,
  ]);

  const handleOpenInChat = (environmentId: EnvironmentId, threadId: ThreadId) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };

  return (
    <SidebarInset className="h-dvh">
      <div className="relative flex h-full min-h-0 overflow-hidden bg-term-bg font-mono text-term-ink">
        {/* Whisper-quiet floating TouchDesigner path bar (top-left) */}
        {!effectiveMaximized ? (
          <div
            data-terminal-control=""
            className="absolute top-3 left-3 right-3 z-20 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-term-dim"
          >
            <button
              type="button"
              onClick={() => void navigateToMainApp()}
              aria-label={gt`Back to chat`}
              className="hover:text-term-ink"
            >
              {"←"}
            </button>
            {environments.length > 1 ? (
              <>
                <select
                  aria-label={gt`Select environment`}
                  value={activeEnvironmentId ?? ""}
                  onChange={(event) => {
                    const nextEnv = event.currentTarget.value as EnvironmentId;
                    setSelectedEnvId(nextEnv);
                    setFocusedThreadId(null);
                    setSelectedNodeId(null);
                    setFitRequestKey((count) => count + 1);
                  }}
                  className="max-w-36 truncate bg-term-bg text-2xs text-term-dim hover:text-term-ink focus:outline-none"
                >
                  {environments.map((env) => (
                    <option key={env.environmentId} value={env.environmentId}>
                      {env.label}
                    </option>
                  ))}
                </select>
                <span aria-hidden>{"/"}</span>
              </>
            ) : null}
            {envTopLevelShells.length > 0 ? (
              <select
                aria-label={gt`Select active task`}
                value={viewMode === "all" ? "__all__" : (effectiveRootShell?.id ?? "")}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  if (value === "__all__") {
                    setViewMode("all");
                    setFitRequestKey((count) => count + 1);
                    return;
                  }
                  setViewMode("focused");
                  setFocusedThreadId(value as ThreadId);
                  setFitRequestKey((count) => count + 1);
                }}
                className="max-w-xs truncate bg-term-bg text-2xs text-term-muted hover:text-term-ink focus:outline-none"
              >
                <option value="__all__">{gt`all tasks`}</option>
                {envTopLevelShells.map((shell) => (
                  <option key={shell.id} value={shell.id}>
                    {shell.source.title.trim() || gt`untitled`}
                  </option>
                ))}
              </select>
            ) : null}
            {viewMode === "focused" &&
            focusedThreadKey !== null &&
            activeWorkflowConfig !== null ? (
              <>
                <span aria-hidden>{"/"}</span>
                <select
                  aria-label={gt`Workflow style`}
                  value={activeWorkflowConfig.style}
                  onChange={(event) => {
                    setWorkflowStyle(
                      focusedThreadKey,
                      event.currentTarget.value as WorkflowStyleId,
                    );
                    setFitRequestKey((count) => count + 1);
                  }}
                  className="bg-term-bg text-2xs text-term-dim hover:text-term-ink focus:outline-none"
                >
                  {WORKFLOW_STYLES.map((style) => (
                    <option key={style.id} value={style.id}>
                      {workflowStyleLabel(style.id)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setSubsectionModal({ kind: "create" })}
                  className="text-term-muted hover:text-term-ink"
                >
                  <T>+ subsection</T>
                </button>
              </>
            ) : null}
            {activeEnvironmentId !== null && canOperate ? (
              <button
                type="button"
                onClick={openCreateMenu}
                aria-label={gt`Add operator`}
                className="hover:text-term-ink"
              >
                {"+"}
              </button>
            ) : null}
            {requestedThreadMissing ? (
              <span className="text-3xs text-term-rose">
                <T>requested thread unavailable</T>
              </span>
            ) : null}
          </div>
        ) : null}

        {!effectiveMaximized ? (
          layout.nodes.length === 0 ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 bg-term-bg text-xs text-term-muted">
              {activeEnvironmentId !== null && canOperate ? (
                <button
                  type="button"
                  onClick={openCreateMenu}
                  className="border border-term-border px-3 py-1 text-term-ink hover:border-term-ink"
                >
                  <T>+ new task</T>
                </button>
              ) : (
                <span>
                  <T>No active tasks in this environment.</T>
                </span>
              )}
            </div>
          ) : (
            <FlywheelTerminalCanvas
              layout={layout}
              entries={entries}
              selectedNodeId={selectedNode?.id ?? null}
              canOperate={canOperate}
              fitRequestKey={fitRequestKey}
              onSelectNode={(node) => setSelectedNodeId(node.id)}
              onDiveInNode={(node) => {
                setSelectedNodeId(node.id);
                setInspectorMaximized(true);
              }}
              onAttachProvider={(node, instanceId) =>
                setAttachModal({
                  kind: "delegate",
                  targetNode: node,
                  initialInstanceId: instanceId,
                })
              }
              onEditSubsection={(subsection) => setSubsectionModal({ kind: "edit", subsection })}
              onAttachToSubsection={openAttachForSubsection}
              onToggleSubsectionCollapse={(subsectionId) => {
                if (focusedThreadKey !== null) {
                  toggleSubsectionCollapsed(focusedThreadKey, subsectionId, inferredStyle);
                }
              }}
              onAddSubsection={() => setSubsectionModal({ kind: "create" })}
              onOpenCreateMenu={openCreateMenu}
            />
          )
        ) : null}

        {selectedNode !== null ? (
          <FlywheelTerminalInspector
            key={selectedNode.id}
            node={selectedNode}
            entries={entries}
            maximized={effectiveMaximized}
            subsections={viewMode === "focused" ? activeWorkflowConfig?.subsections : undefined}
            currentSubsectionId={selectedLayoutNode?.subsectionId ?? null}
            onChangeSubsection={
              focusedThreadKey !== null
                ? (subsectionId) => {
                    assignNodeToSubsection(
                      focusedThreadKey,
                      selectedNode.id,
                      subsectionId,
                      inferredStyle,
                    );
                    setFitRequestKey((count) => count + 1);
                  }
                : undefined
            }
            onToggleMaximize={() => setInspectorMaximized(!effectiveMaximized)}
            onClose={() => {
              setSelectedNodeId(null);
              setInspectorMaximized(false);
            }}
            onSelectNodeId={(nextId) => {
              if (layout.nodeById.has(nextId)) setSelectedNodeId(nextId);
            }}
            onOpenInChat={handleOpenInChat}
            onAttachChild={(node) =>
              setAttachModal({
                kind: "delegate",
                targetNode: node,
                initialInstanceId: null,
              })
            }
          />
        ) : null}

        {attachModal !== null ? (
          <FlywheelTerminalAttachModal
            mode={attachModal}
            onClose={() => setAttachModal(null)}
            onCreatedThread={(envId, threadId) => {
              setSelectedEnvId(envId);
              setFocusedThreadId(threadId);
              setViewMode("focused");
              setSelectedNodeId(threadNodeId(envId, threadId));
              setFitRequestKey((count) => count + 1);
            }}
            onDelegatedToSubsection={
              focusedThreadKey !== null
                ? (title, subsectionId) => {
                    recordPendingSubsection(focusedThreadKey, title, subsectionId, inferredStyle);
                  }
                : undefined
            }
          />
        ) : null}

        {subsectionModal !== null && focusedThreadKey !== null ? (
          <FlywheelTerminalSubsectionModal
            mode={subsectionModal}
            entries={entries}
            agents={focusedAgents}
            canOperate={canOperate && (focusedLeadNode?.canDelegate ?? false)}
            onClose={() => setSubsectionModal(null)}
            onSave={(name, controller) => {
              if (subsectionModal.kind === "create") {
                addWorkflowSubsection(focusedThreadKey, name, controller, inferredStyle);
              } else {
                updateWorkflowSubsection(
                  focusedThreadKey,
                  subsectionModal.subsection.id,
                  { name, controller },
                  inferredStyle,
                );
              }
              setFitRequestKey((count) => count + 1);
            }}
            onDelete={
              subsectionModal.kind === "edit"
                ? () => {
                    removeWorkflowSubsection(
                      focusedThreadKey,
                      subsectionModal.subsection.id,
                      inferredStyle,
                    );
                    setFitRequestKey((count) => count + 1);
                  }
                : undefined
            }
            onAttachAgent={
              subsectionModal.kind === "edit"
                ? () => openAttachForSubsection(subsectionModal.subsection)
                : undefined
            }
          />
        ) : null}
      </div>
    </SidebarInset>
  );
}
