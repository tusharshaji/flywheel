import {
  type EnvironmentId,
  type ModelSelection,
  type NodeId,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  resolveOverviewSubagentStopTarget,
  type OverviewSubagentStopTarget,
} from "@t3tools/client-runtime/state/thread-subagents";
import * as DateTime from "effect/DateTime";

import { isBlockedByLead, type FlywheelRun } from "../flywheelStore";
import {
  resolveAgentSubsectionId,
  type TaskWorkflowConfig,
  type TerminalWorkflowSubsection,
} from "./flywheelTerminalWorkflow";

export type TerminalNodeStatus =
  | "running"
  | "waiting"
  | "needs_you"
  | "paused"
  | "completed"
  | "failed"
  | "idle";

export type TerminalNodeOrigin = "lead" | "app_owned" | "provider_native" | "workflow";

export interface TerminalMapNode {
  readonly id: string;
  readonly kind: "task" | "subagent";
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly parentThreadId: ThreadId | null;
  readonly subagentId: NodeId | null;
  readonly origin: TerminalNodeOrigin;
  readonly role: string;
  readonly title: string;
  readonly prompt: string | null;
  readonly progress: string | null;
  readonly result: string | null;
  readonly status: TerminalNodeStatus;
  readonly modelSelection: ModelSelection | null;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly startedAtMs: number | null;
  readonly completedAtMs: number | null;
  readonly updatedAtMs: number;
  readonly flywheelRun: FlywheelRun | null;
  readonly depth: number;
  readonly parentId: string | null;
  readonly childIds: ReadonlyArray<string>;
  readonly canDelegate: boolean;
  readonly canMessage: boolean;
  readonly stopTarget: OverviewSubagentStopTarget | null;
}

export interface TerminalMapEdge {
  readonly id: string;
  readonly fromId: string;
  readonly toId: string;
  readonly status: TerminalNodeStatus;
  readonly label: string | null;
}

export interface TerminalLayoutNode {
  readonly node: TerminalMapNode;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly boxHeight: number;
  readonly portOffsetY: number;
  readonly subsectionId: string | null;
  readonly compact: boolean;
  readonly showLeftPort: boolean;
  readonly showBottomPort: boolean;
}

export interface TerminalLayoutSubsection {
  readonly subsection: TerminalWorkflowSubsection;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly headerHeight: number;
  readonly agentCount: number;
  readonly status: TerminalNodeStatus;
  readonly collapsed: boolean;
}

export interface TerminalLayoutEdge {
  readonly edge: TerminalMapEdge;
  readonly path: string;
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
}

export interface TerminalGraphLayout {
  readonly nodes: ReadonlyArray<TerminalLayoutNode>;
  readonly subsections: ReadonlyArray<TerminalLayoutSubsection>;
  readonly edges: ReadonlyArray<TerminalLayoutEdge>;
  readonly width: number;
  readonly height: number;
  readonly nodeById: ReadonlyMap<string, TerminalLayoutNode>;
  readonly addSubsectionAnchor: { readonly x: number; readonly y: number } | null;
}

export interface TerminalViewportTransform {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

const TERMINAL_NODE_WIDTH = 264;
const TERMINAL_NODE_SUMMARY_HEIGHT = 24;
const TERMINAL_NODE_BOX_HEIGHT = 96;
const TERMINAL_NODE_FOOTER_HEIGHT = 20;
const TERMINAL_NODE_HEIGHT =
  TERMINAL_NODE_SUMMARY_HEIGHT + TERMINAL_NODE_BOX_HEIGHT + TERMINAL_NODE_FOOTER_HEIGHT;
const TERMINAL_NODE_PORT_OFFSET_Y = TERMINAL_NODE_SUMMARY_HEIGHT + TERMINAL_NODE_BOX_HEIGHT / 2;

const COMPACT_LEAD_WIDTH = 224;
const COMPACT_LEAD_SUMMARY_H = 18;
const COMPACT_LEAD_BOX_H = 76;
const COMPACT_LEAD_FOOTER_H = 16;
const COMPACT_LEAD_HEIGHT = COMPACT_LEAD_SUMMARY_H + COMPACT_LEAD_BOX_H + COMPACT_LEAD_FOOTER_H;
const COMPACT_LEAD_PORT_Y = COMPACT_LEAD_SUMMARY_H + COMPACT_LEAD_BOX_H / 2;

const COMPACT_AGENT_WIDTH = 212;
const COMPACT_AGENT_SUMMARY_H = 18;
const COMPACT_AGENT_BOX_H = 56;
const COMPACT_AGENT_FOOTER_H = 16;
const COMPACT_AGENT_HEIGHT = COMPACT_AGENT_SUMMARY_H + COMPACT_AGENT_BOX_H + COMPACT_AGENT_FOOTER_H;
const COMPACT_AGENT_PORT_Y = COMPACT_AGENT_SUMMARY_H + COMPACT_AGENT_BOX_H / 2;

const SUBSECTION_HEADER_H = 30;
const SUBSECTION_EMPTY_H = 34;
const SUBSECTION_PAD_X = 12;
const SUBSECTION_PAD_TOP = 10;
const SUBSECTION_PAD_BOTTOM = 12;
const SUBSECTION_MIN_WIDTH = 248;
const SUBSECTION_STACK_GAP = 12;
const COLUMN_RAIL_OFFSET = 16;
const SUBSECTION_COL_GAP = 32;
const AGENT_H_GAP = 16;
const CHILD_H_GAP = 24;
const AGENT_V_GAP = 12;
const MAX_ROW_SLOTS = 1;

const COLUMN_GAP = 76;
const LEAD_TO_SUB_V_GAP = 32;
const SIBLING_GAP = 28;
const TREE_GAP = 64;
const CANVAS_PADDING = 36;
export const MIN_ZOOM = 0.35;
export const MAX_ZOOM = 1.65;

export function threadNodeId(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `thread:${environmentId}:${threadId}`;
}

export function subagentNodeId(environmentId: EnvironmentId, subagentId: NodeId): string {
  return `subagent:${environmentId}:${subagentId}`;
}

export function parseRoleAndTitle(
  rawTitle: string,
  fallbackRole: string,
): { readonly role: string; readonly title: string } {
  const trimmed = rawTitle.trim();
  if (!trimmed) return { role: fallbackRole, title: fallbackRole };
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0 && colonIdx <= 28) {
    const role = trimmed.slice(0, colonIdx).trim();
    const rest = trimmed.slice(colonIdx + 1).trim();
    if (role.length > 0 && rest.length > 0) {
      return { role, title: rest };
    }
  }
  return { role: fallbackRole, title: trimmed };
}

function isActiveWorkStatus(status: string | null | undefined): boolean {
  return (
    status === "running" ||
    status === "starting" ||
    status === "queued" ||
    status === "preparing" ||
    status === "pending"
  );
}

function deriveShellNodeStatus(
  shell: Pick<
    OrchestrationV2ThreadShell,
    "activeRunId" | "pendingRuntimeRequest" | "status" | "activityRunStatus" | "latestRunId"
  >,
  flywheelRun: FlywheelRun | null,
): TerminalNodeStatus {
  if (shell.pendingRuntimeRequest !== null) return "waiting";
  if (shell.activeRunId !== null || isActiveWorkStatus(shell.activityRunStatus ?? shell.status)) {
    return "running";
  }
  if (flywheelRun !== null && flywheelRun.status !== "ended") {
    if (flywheelRun.status === "awaitingApproval") return "waiting";
    if (isBlockedByLead(flywheelRun)) return "needs_you";
    if (flywheelRun.status === "running") return "running";
    if (flywheelRun.status === "paused") return "paused";
  }
  if (shell.status === "failed") return "failed";
  if (shell.status === "interrupted" || shell.status === "cancelled") return "paused";
  if (shell.latestRunId !== null) return "completed";
  return "idle";
}

function deriveSubagentStatus(
  subagent: Pick<OrchestrationV2Subagent, "status">,
  childShell: OrchestrationV2ThreadShell | null,
): TerminalNodeStatus {
  if (childShell !== null) {
    if (childShell.pendingRuntimeRequest !== null) return "waiting";
    if (
      childShell.activeRunId !== null ||
      isActiveWorkStatus(childShell.activityRunStatus ?? childShell.status)
    ) {
      return "running";
    }
  }
  switch (subagent.status) {
    case "running":
    case "pending":
      return "running";
    case "waiting":
      return "waiting";
    case "failed":
      return "failed";
    case "completed":
      return "completed";
    case "cancelled":
    case "interrupted":
      return "paused";
    default:
      return "idle";
  }
}

export interface TaskTreeInput {
  readonly environmentId: EnvironmentId;
  readonly rootShell: OrchestrationV2ThreadShell;
  readonly rootProjection: Pick<ThreadStructure, "runs" | "subagents"> | null;
  readonly flywheelRun: FlywheelRun | null;
  readonly descendantShells: ReadonlyArray<OrchestrationV2ThreadShell>;
}

interface MutableNode {
  id: string;
  kind: "task" | "subagent";
  environmentId: EnvironmentId;
  threadId: ThreadId | null;
  parentThreadId: ThreadId | null;
  subagentId: NodeId | null;
  origin: TerminalNodeOrigin;
  role: string;
  title: string;
  prompt: string | null;
  progress: string | null;
  result: string | null;
  status: TerminalNodeStatus;
  modelSelection: ModelSelection | null;
  worktreePath: string | null;
  branch: string | null;
  startedAtMs: number | null;
  completedAtMs: number | null;
  updatedAtMs: number;
  flywheelRun: FlywheelRun | null;
  depth: number;
  parentId: string | null;
  childIds: string[];
  canDelegate: boolean;
  canMessage: boolean;
  stopTarget: OverviewSubagentStopTarget | null;
}

function toMillis(dt: DateTime.Utc | null | undefined): number | null {
  return dt == null ? null : DateTime.toEpochMillis(dt);
}

function isProviderNativeShell(
  shell: Pick<OrchestrationV2ThreadShell, "lineage" | "creationSource">,
) {
  return shell.lineage.relationshipToParent === "subagent" && shell.creationSource === "provider";
}

/**
 * Builds the root task + all its delegated & nested subagents into a deduplicated tree.
 * Combines live descendant shells (for nested hierarchy & worktree info) with the root
 * projection's `subagents` list (which carries prompts, progress, results, and provider-native agents).
 */
export function buildTaskTree(input: TaskTreeInput): {
  readonly roots: ReadonlyArray<TerminalMapNode>;
  readonly nodes: ReadonlyArray<TerminalMapNode>;
  readonly edges: ReadonlyArray<TerminalMapEdge>;
} {
  const { environmentId, rootShell, rootProjection, flywheelRun, descendantShells } = input;
  const nodeMap = new Map<string, MutableNode>();
  const edges: TerminalMapEdge[] = [];

  const rootId = threadNodeId(environmentId, rootShell.id);
  const rootUpdatedAtMs = DateTime.toEpochMillis(rootShell.updatedAt);
  const rootStatus = deriveShellNodeStatus(rootShell, flywheelRun);
  const rootHasEligibleRun =
    rootShell.latestRunId !== null ||
    rootShell.activeRunId !== null ||
    (rootProjection?.runs.some(
      (run) =>
        run.rootNodeId !== null &&
        run.status !== "rolled_back" &&
        run.status !== "queued" &&
        (run.startedAt !== null ||
          run.status === "preparing" ||
          run.status === "starting" ||
          run.status === "running" ||
          run.status === "waiting"),
    ) ??
      false);

  const rootNode: MutableNode = {
    id: rootId,
    kind: "task",
    environmentId,
    threadId: rootShell.id,
    parentThreadId: null,
    subagentId: null,
    origin: "lead",
    role: flywheelRun ? "FLYWHEEL" : "LEAD",
    title: rootShell.title.trim() || "Untitled task",
    prompt: flywheelRun?.objective ?? null,
    progress: flywheelRun?.statusDetail ?? null,
    result: null,
    status: rootStatus,
    modelSelection: flywheelRun?.lead ?? rootShell.modelSelection,
    worktreePath: rootShell.worktreePath,
    branch: rootShell.branch,
    startedAtMs:
      flywheelRun?.startedAt ??
      toMillis(
        rootShell.activityRunStartedAt ?? rootShell.latestRunStartedAt ?? rootShell.createdAt,
      ),
    completedAtMs: flywheelRun?.endedAt ?? toMillis(rootShell.latestRunCompletedAt),
    updatedAtMs: rootUpdatedAtMs,
    flywheelRun,
    depth: 0,
    parentId: null,
    childIds: [],
    canDelegate: rootShell.archivedAt === null && rootHasEligibleRun,
    canMessage: rootShell.archivedAt === null,
    stopTarget:
      rootStatus === "running" || rootStatus === "waiting"
        ? { kind: "thread", input: { threadId: rootShell.id } }
        : null,
  };
  nodeMap.set(rootId, rootNode);

  const archivedChildThreadIds = new Set<ThreadId>();
  for (const shell of descendantShells) {
    if (shell.archivedAt !== null) archivedChildThreadIds.add(shell.id);
  }

  const subagentByChildThread = new Map<ThreadId, OrchestrationV2Subagent>();
  const threadlessSubagents: OrchestrationV2Subagent[] = [];
  for (const subagent of rootProjection?.subagents ?? []) {
    if (subagent.childThreadId !== null) {
      if (archivedChildThreadIds.has(subagent.childThreadId)) continue;
      const existing = subagentByChildThread.get(subagent.childThreadId);
      if (
        existing === undefined ||
        DateTime.toEpochMillis(subagent.updatedAt) >= DateTime.toEpochMillis(existing.updatedAt)
      ) {
        subagentByChildThread.set(subagent.childThreadId, subagent);
      }
    } else if (subagent.workflow === undefined) {
      threadlessSubagents.push(subagent);
    }
  }

  const sortedDescendants = [...descendantShells]
    .filter((shell) => shell.id !== rootShell.id && shell.archivedAt === null)
    .toSorted(
      (left, right) =>
        DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt) ||
        left.id.localeCompare(right.id),
    );
  const shellById = new Map<ThreadId, OrchestrationV2ThreadShell>([[rootShell.id, rootShell]]);
  for (const shell of sortedDescendants) shellById.set(shell.id, shell);

  const attachChild = (parent: MutableNode, child: MutableNode, edgeLabel: string | null) => {
    if (parent.childIds.includes(child.id)) return;
    parent.childIds.push(child.id);
    child.parentId = parent.id;
    child.depth = parent.depth + 1;
    edges.push({
      id: `${parent.id}->${child.id}`,
      fromId: parent.id,
      toId: child.id,
      status: child.status,
      label: edgeLabel,
    });
  };

  for (const shell of sortedDescendants) {
    const id = threadNodeId(environmentId, shell.id);
    if (nodeMap.has(id)) continue;
    const subagent = subagentByChildThread.get(shell.id) ?? null;
    const native = subagent?.origin === "provider_native" || isProviderNativeShell(shell);
    const rawTitle = subagent?.title?.trim() || shell.title.trim();
    const { role, title } = parseRoleAndTitle(rawTitle, native ? "NATIVE" : "SUBAGENT");
    const status = subagent
      ? deriveSubagentStatus(subagent, shell)
      : deriveShellNodeStatus(shell, null);
    const parentThreadId = shell.lineage.parentThreadId ?? rootShell.id;
    const node: MutableNode = {
      id,
      kind: "subagent",
      environmentId,
      threadId: shell.id,
      parentThreadId,
      subagentId: subagent?.id ?? null,
      origin: native ? "provider_native" : (subagent?.origin ?? "app_owned"),
      role,
      title,
      prompt: subagent?.prompt ?? null,
      progress: subagent?.progress ?? null,
      result: subagent?.result ?? null,
      status,
      modelSelection: subagent?.modelSelection ?? shell.modelSelection,
      worktreePath: shell.worktreePath,
      branch: shell.branch,
      startedAtMs:
        toMillis(subagent?.startedAt) ??
        toMillis(shell.activityRunStartedAt ?? shell.latestRunStartedAt ?? shell.createdAt),
      completedAtMs: toMillis(subagent?.completedAt) ?? toMillis(shell.latestRunCompletedAt),
      updatedAtMs: DateTime.toEpochMillis(shell.updatedAt),
      flywheelRun: null,
      depth: 1,
      parentId: null,
      childIds: [],
      canDelegate: !native && (shell.latestRunId !== null || shell.activeRunId !== null),
      canMessage: !native,
      stopTarget: resolveOverviewSubagentStopTarget({
        subagent,
        childThreadId: shell.id,
        childShell: shell,
        active: status === "running" || status === "waiting",
      }),
    };
    nodeMap.set(id, node);
  }

  for (const shell of sortedDescendants) {
    const id = threadNodeId(environmentId, shell.id);
    const child = nodeMap.get(id);
    if (!child) continue;
    const parentTid = shell.lineage.parentThreadId;
    const parentNode =
      (parentTid !== null ? nodeMap.get(threadNodeId(environmentId, parentTid)) : undefined) ??
      rootNode;
    const parentShell = parentTid !== null ? shellById.get(parentTid) : rootShell;
    const isolatedWorktree =
      shell.worktreePath !== null && shell.worktreePath !== (parentShell?.worktreePath ?? null);
    const edgeLabel =
      child.origin === "provider_native" ? "native" : isolatedWorktree ? "worktree" : "shared";
    attachChild(parentNode, child, edgeLabel);
  }

  // App-owned projected subagents whose child thread shell has not hydrated into the family store yet.
  for (const [childTid, subagent] of subagentByChildThread) {
    const id = threadNodeId(environmentId, childTid);
    if (nodeMap.has(id)) continue;
    const native = subagent.origin === "provider_native";
    const rawTitle = subagent.title?.trim() || subagent.prompt.split("\n")[0]?.trim() || "Subagent";
    const { role, title } = parseRoleAndTitle(rawTitle, native ? "NATIVE" : "SUBAGENT");
    const status = deriveSubagentStatus(subagent, null);
    const node: MutableNode = {
      id,
      kind: "subagent",
      environmentId,
      threadId: childTid,
      parentThreadId: rootShell.id,
      subagentId: subagent.id,
      origin: subagent.origin,
      role,
      title,
      prompt: subagent.prompt,
      progress: subagent.progress ?? null,
      result: subagent.result,
      status,
      modelSelection: subagent.modelSelection ?? null,
      worktreePath: null,
      branch: null,
      startedAtMs: toMillis(subagent.startedAt),
      completedAtMs: toMillis(subagent.completedAt),
      updatedAtMs: DateTime.toEpochMillis(subagent.updatedAt),
      flywheelRun: null,
      depth: 1,
      parentId: null,
      childIds: [],
      canDelegate: false,
      canMessage: false,
      stopTarget: resolveOverviewSubagentStopTarget({
        subagent,
        childThreadId: childTid,
        childShell: null,
        active: status === "running" || status === "waiting",
      }),
    };
    nodeMap.set(id, node);
    attachChild(rootNode, node, native ? "native" : "shared");
  }

  // Threadless subagents: provider-native agents AND remote app-owned delegations without a local childThreadId.
  const sortedThreadless = [...threadlessSubagents].toSorted(
    (left, right) =>
      DateTime.toEpochMillis(left.startedAt ?? left.updatedAt) -
        DateTime.toEpochMillis(right.startedAt ?? right.updatedAt) ||
      left.id.localeCompare(right.id),
  );
  for (const subagent of sortedThreadless) {
    const id = subagentNodeId(environmentId, subagent.id);
    if (nodeMap.has(id)) continue;
    const isRemote = subagent.remoteChild !== undefined;
    const rawTitle = subagent.title?.trim() || subagent.prompt.split("\n")[0]?.trim() || "Agent";
    const { role, title } = parseRoleAndTitle(rawTitle, isRemote ? "REMOTE" : "NATIVE");
    const status = deriveSubagentStatus(subagent, null);
    const node: MutableNode = {
      id,
      kind: "subagent",
      environmentId,
      threadId: null,
      parentThreadId: rootShell.id,
      subagentId: subagent.id,
      origin: isRemote ? "app_owned" : subagent.origin,
      role,
      title,
      prompt: subagent.prompt,
      progress: subagent.progress ?? null,
      result: subagent.result,
      status,
      modelSelection: subagent.modelSelection ?? null,
      worktreePath: null,
      branch: null,
      startedAtMs: toMillis(subagent.startedAt),
      completedAtMs: toMillis(subagent.completedAt),
      updatedAtMs: DateTime.toEpochMillis(subagent.updatedAt),
      flywheelRun: null,
      depth: 1,
      parentId: null,
      childIds: [],
      canDelegate: false,
      canMessage: false,
      stopTarget: resolveOverviewSubagentStopTarget({
        subagent,
        childThreadId: null,
        childShell: null,
        active: status === "running" || status === "waiting",
      }),
    };
    nodeMap.set(id, node);
    attachChild(rootNode, node, isRemote ? "remote" : "native");
  }

  const assignDepth = (node: MutableNode, depth: number) => {
    node.depth = depth;
    for (const childId of node.childIds) {
      const child = nodeMap.get(childId);
      if (child) assignDepth(child, depth + 1);
    }
  };
  assignDepth(rootNode, 0);

  return {
    roots: [rootNode],
    nodes: [...nodeMap.values()],
    edges,
  };
}

/**
 * Removes completed subagent subtrees from a task tree when hiding finished work.
 * Keeps any completed parent that still has a non-completed descendant so active children stay wired.
 */
export function pruneCompletedSubagents(
  tree: {
    readonly roots: ReadonlyArray<TerminalMapNode>;
    readonly nodes: ReadonlyArray<TerminalMapNode>;
    readonly edges: ReadonlyArray<TerminalMapEdge>;
  },
  hideCompleted: boolean,
): {
  readonly tree: {
    readonly roots: ReadonlyArray<TerminalMapNode>;
    readonly nodes: ReadonlyArray<TerminalMapNode>;
    readonly edges: ReadonlyArray<TerminalMapEdge>;
  };
  readonly hiddenCount: number;
} {
  if (!hideCompleted) return { tree, hiddenCount: 0 };

  const nodeById = new Map<string, TerminalMapNode>();
  for (const node of tree.nodes) nodeById.set(node.id, node);

  const keepCache = new Map<string, boolean>();
  const shouldKeep = (nodeId: string, visited: Set<string>): boolean => {
    const cached = keepCache.get(nodeId);
    if (cached !== undefined) return cached;
    if (visited.has(nodeId)) return false;
    visited.add(nodeId);
    const node = nodeById.get(nodeId);
    if (!node) return false;
    if (node.kind === "task") {
      keepCache.set(nodeId, true);
      return true;
    }
    const anyChildKept = node.childIds.some((childId) => shouldKeep(childId, visited));
    const keep = node.status !== "completed" || anyChildKept;
    keepCache.set(nodeId, keep);
    return keep;
  };

  let hiddenCount = 0;
  const keptNodes: TerminalMapNode[] = [];
  const keptIds = new Set<string>();
  for (const node of tree.nodes) {
    if (shouldKeep(node.id, new Set())) {
      keptIds.add(node.id);
    } else if (node.kind === "subagent") {
      hiddenCount += 1;
    }
  }
  for (const node of tree.nodes) {
    if (!keptIds.has(node.id)) continue;
    keptNodes.push({
      ...node,
      childIds: node.childIds.filter((childId) => keptIds.has(childId)),
    });
  }
  const keptById = new Map(keptNodes.map((node) => [node.id, node]));
  const keptRoots = tree.roots
    .map((root) => keptById.get(root.id))
    .filter((root): root is TerminalMapNode => root !== undefined);
  const keptEdges = tree.edges.filter((edge) => keptIds.has(edge.fromId) && keptIds.has(edge.toId));

  return {
    tree: { roots: keptRoots, nodes: keptNodes, edges: keptEdges },
    hiddenCount,
  };
}

/** Smooth rounded trunk from top Lead's bottom port across a horizontal bus into each column's left rail. */
function columnRailEdgePath(
  fromX: number,
  fromY: number,
  busY: number,
  railX: number,
  toX: number,
  toY: number,
): string {
  const r = 8;
  const dx = railX - fromX;
  if (Math.abs(dx) < r * 2) {
    return [
      `M ${fromX} ${fromY}`,
      `C ${fromX} ${busY}, ${railX} ${fromY}, ${railX} ${busY + r}`,
      `L ${railX} ${toY - r}`,
      `Q ${railX} ${toY}, ${railX + r} ${toY}`,
      `L ${toX} ${toY}`,
    ].join(" ");
  }
  const dir = dx > 0 ? 1 : -1;
  return [
    `M ${fromX} ${fromY}`,
    `L ${fromX} ${busY - r}`,
    `Q ${fromX} ${busY}, ${fromX + dir * r} ${busY}`,
    `L ${railX - dir * r} ${busY}`,
    `Q ${railX} ${busY}, ${railX} ${busY + r}`,
    `L ${railX} ${toY - r}`,
    `Q ${railX} ${toY}, ${railX + r} ${toY}`,
    `L ${toX} ${toY}`,
  ].join(" ");
}

/** Smooth horizontal cubic Bezier flow pipe connecting parent's right port to child's left port. */
function bezierEdgePath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(32, Math.abs(x2 - x1) * 0.52);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function layoutTerminalForest(
  trees: ReadonlyArray<{
    readonly roots: ReadonlyArray<TerminalMapNode>;
    readonly nodes: ReadonlyArray<TerminalMapNode>;
    readonly edges: ReadonlyArray<TerminalMapEdge>;
  }>,
): TerminalGraphLayout {
  const nodeLookup = new Map<string, TerminalMapNode>();
  const allEdges: TerminalMapEdge[] = [];
  const rootIds: string[] = [];

  for (const tree of trees) {
    for (const node of tree.nodes) nodeLookup.set(node.id, node);
    for (const edge of tree.edges) allEdges.push(edge);
    for (const root of tree.roots) rootIds.push(root.id);
  }

  const subtreeHeightCache = new Map<string, number>();
  const computeSubtreeHeight = (nodeId: string, visited: Set<string>): number => {
    const cached = subtreeHeightCache.get(nodeId);
    if (cached !== undefined) return cached;
    if (visited.has(nodeId)) return TERMINAL_NODE_HEIGHT;
    visited.add(nodeId);
    const node = nodeLookup.get(nodeId);
    if (!node || node.childIds.length === 0) {
      subtreeHeightCache.set(nodeId, TERMINAL_NODE_HEIGHT);
      return TERMINAL_NODE_HEIGHT;
    }
    let total = 0;
    for (let i = 0; i < node.childIds.length; i += 1) {
      if (i > 0) total += SIBLING_GAP;
      total += computeSubtreeHeight(node.childIds[i]!, visited);
    }
    const height = Math.max(TERMINAL_NODE_HEIGHT, total);
    subtreeHeightCache.set(nodeId, height);
    return height;
  };

  const positioned = new Map<string, TerminalLayoutNode>();
  const placeNode = (nodeId: string, depth: number, topY: number, visited: Set<string>) => {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    const node = nodeLookup.get(nodeId);
    if (!node) return;
    const subtreeH = computeSubtreeHeight(nodeId, new Set());
    const x = CANVAS_PADDING + depth * (TERMINAL_NODE_WIDTH + COLUMN_GAP);
    const y = topY + (subtreeH - TERMINAL_NODE_HEIGHT) / 2;
    positioned.set(nodeId, {
      node,
      x,
      y,
      width: TERMINAL_NODE_WIDTH,
      height: TERMINAL_NODE_HEIGHT,
      boxHeight: TERMINAL_NODE_BOX_HEIGHT,
      portOffsetY: TERMINAL_NODE_PORT_OFFSET_Y,
      subsectionId: null,
      compact: false,
      showLeftPort: node.parentId !== null,
      showBottomPort: false,
    });
    if (node.childIds.length === 0) return;
    let childrenTotal = 0;
    for (let i = 0; i < node.childIds.length; i += 1) {
      if (i > 0) childrenTotal += SIBLING_GAP;
      childrenTotal += computeSubtreeHeight(node.childIds[i]!, new Set());
    }
    let childY = topY + Math.max(0, (subtreeH - childrenTotal) / 2);
    for (const childId of node.childIds) {
      const childH = computeSubtreeHeight(childId, new Set());
      placeNode(childId, depth + 1, childY, visited);
      childY += childH + SIBLING_GAP;
    }
  };

  let cursorY = CANVAS_PADDING;
  for (let i = 0; i < rootIds.length; i += 1) {
    const rootId = rootIds[i]!;
    if (i > 0) cursorY += TREE_GAP;
    const height = computeSubtreeHeight(rootId, new Set());
    placeNode(rootId, 0, cursorY, new Set());
    cursorY += height;
  }

  const layoutNodes = [...positioned.values()];
  let maxX = CANVAS_PADDING * 2 + TERMINAL_NODE_WIDTH;
  let maxY = CANVAS_PADDING * 2 + TERMINAL_NODE_HEIGHT;
  for (const item of layoutNodes) {
    maxX = Math.max(maxX, item.x + item.width + CANVAS_PADDING);
    maxY = Math.max(maxY, item.y + item.height + CANVAS_PADDING);
  }

  const layoutEdges: TerminalLayoutEdge[] = [];
  for (const edge of allEdges) {
    const from = positioned.get(edge.fromId);
    const to = positioned.get(edge.toId);
    if (!from || !to) continue;
    const fromX = from.x + from.width;
    const fromY = from.y + from.portOffsetY;
    const toX = to.x;
    const toY = to.y + to.portOffsetY;
    layoutEdges.push({
      edge,
      path: bezierEdgePath(fromX, fromY, toX, toY),
      fromX,
      fromY,
      toX,
      toY,
    });
  }

  return {
    nodes: layoutNodes,
    subsections: [],
    edges: layoutEdges,
    width: maxX,
    height: maxY,
    nodeById: positioned,
    addSubsectionAnchor: null,
  };
}

function summarizeSubsectionStatus(nodes: ReadonlyArray<TerminalMapNode>): TerminalNodeStatus {
  if (nodes.some((node) => node.status === "running")) return "running";
  if (nodes.some((node) => node.status === "waiting" || node.status === "needs_you")) {
    return "waiting";
  }
  if (nodes.some((node) => node.status === "failed")) return "failed";
  if (nodes.some((node) => node.status === "completed")) return "completed";
  return "idle";
}

/**
 * Lays out a single task as a compact stacked TouchDesigner "workflow home":
 * Column 0: Lead task
 * Column 1: Tightly stacked subsection rooms (with flowing lines from Lead to each subsection),
 * each containing its agents in compact horizontal rows (with parent -> child wires inside).
 */
export function layoutWorkflowHome(
  tree: {
    readonly roots: ReadonlyArray<TerminalMapNode>;
    readonly nodes: ReadonlyArray<TerminalMapNode>;
    readonly edges: ReadonlyArray<TerminalMapEdge>;
  },
  config: TaskWorkflowConfig,
): TerminalGraphLayout {
  const root = tree.roots[0];
  if (!root) {
    return {
      nodes: [],
      subsections: [],
      edges: [],
      width: CANVAS_PADDING * 2 + COMPACT_LEAD_WIDTH,
      height: CANVAS_PADDING * 2 + COMPACT_LEAD_HEIGHT,
      nodeById: new Map(),
      addSubsectionAnchor: null,
    };
  }

  if (config.subsections.length === 0) {
    const fallback = layoutTerminalForest([tree]);
    const leadPos = fallback.nodeById.get(root.id);
    return {
      ...fallback,
      addSubsectionAnchor: {
        x: leadPos?.x ?? CANVAS_PADDING,
        y: (leadPos ? leadPos.y + leadPos.height : CANVAS_PADDING + TERMINAL_NODE_HEIGHT) + 16,
      },
    };
  }

  const nodeLookup = new Map<string, TerminalMapNode>();
  for (const node of tree.nodes) nodeLookup.set(node.id, node);

  const collapsedSet = new Set(config.collapsedIds ?? []);

  // Measure a compact agent subtree (nested children branch horizontally rightward).
  const measureCompactSubtree = (
    nodeId: string,
    visited: Set<string>,
  ): { readonly width: number; readonly height: number; readonly cols: number } => {
    if (visited.has(nodeId)) {
      return { width: COMPACT_AGENT_WIDTH, height: COMPACT_AGENT_HEIGHT, cols: 1 };
    }
    visited.add(nodeId);
    const node = nodeLookup.get(nodeId);
    if (!node || node.childIds.length === 0) {
      return { width: COMPACT_AGENT_WIDTH, height: COMPACT_AGENT_HEIGHT, cols: 1 };
    }
    let childrenH = 0;
    let maxChildW = 0;
    let maxChildCols = 0;
    for (let i = 0; i < node.childIds.length; i += 1) {
      if (i > 0) childrenH += AGENT_V_GAP;
      const childDim = measureCompactSubtree(node.childIds[i]!, new Set(visited));
      childrenH += childDim.height;
      maxChildW = Math.max(maxChildW, childDim.width);
      maxChildCols = Math.max(maxChildCols, childDim.cols);
    }
    return {
      width: COMPACT_AGENT_WIDTH + CHILD_H_GAP + maxChildW,
      height: Math.max(COMPACT_AGENT_HEIGHT, childrenH),
      cols: 1 + maxChildCols,
    };
  };

  // Bucket direct children of the Lead into subsections.
  const agentsBySubsection = new Map<string, TerminalMapNode[]>();
  for (const sub of config.subsections) agentsBySubsection.set(sub.id, []);
  for (const childId of root.childIds) {
    const child = nodeLookup.get(childId);
    if (!child) continue;
    const subId = resolveAgentSubsectionId(child, config) ?? config.subsections[0]!.id;
    agentsBySubsection.get(subId)?.push(child);
  }

  interface PackedRow {
    readonly items: ReadonlyArray<{
      readonly agent: TerminalMapNode;
      readonly width: number;
      readonly height: number;
    }>;
    readonly width: number;
    readonly height: number;
  }

  interface MeasuredSubsection {
    readonly subsection: TerminalWorkflowSubsection;
    readonly assigned: ReadonlyArray<TerminalMapNode>;
    readonly collapsed: boolean;
    readonly rows: ReadonlyArray<PackedRow>;
    readonly height: number;
    readonly status: TerminalNodeStatus;
  }

  const measured: Array<MeasuredSubsection & { readonly contentWidth: number }> = [];

  for (const subsection of config.subsections) {
    const assigned = agentsBySubsection.get(subsection.id) ?? [];
    const collapsed = collapsedSet.has(subsection.id);
    const status = summarizeSubsectionStatus(assigned);

    if (assigned.length === 0 || collapsed) {
      measured.push({
        subsection,
        assigned,
        collapsed,
        rows: [],
        contentWidth: 0,
        height: SUBSECTION_EMPTY_H,
        status,
      });
      continue;
    }

    const rows: PackedRow[] = [];
    let currentItems: Array<{
      readonly agent: TerminalMapNode;
      readonly width: number;
      readonly height: number;
    }> = [];
    let currentSlots = 0;
    let currentWidth = 0;
    let currentHeight = 0;

    const flushRow = () => {
      if (currentItems.length === 0) return;
      rows.push({ items: currentItems, width: currentWidth, height: currentHeight });
      currentItems = [];
      currentSlots = 0;
      currentWidth = 0;
      currentHeight = 0;
    };

    for (const agent of assigned) {
      const dim = measureCompactSubtree(agent.id, new Set());
      if (currentItems.length > 0 && currentSlots + dim.cols > MAX_ROW_SLOTS) {
        flushRow();
      }
      if (currentItems.length > 0) currentWidth += AGENT_H_GAP;
      currentItems.push({ agent, width: dim.width, height: dim.height });
      currentSlots += dim.cols;
      currentWidth += dim.width;
      currentHeight = Math.max(currentHeight, dim.height);
    }
    flushRow();

    let rowsTotalH = 0;
    let widestRow = 0;
    for (let i = 0; i < rows.length; i += 1) {
      if (i > 0) rowsTotalH += AGENT_V_GAP;
      rowsTotalH += rows[i]!.height;
      widestRow = Math.max(widestRow, rows[i]!.width);
    }
    const totalHeight =
      SUBSECTION_HEADER_H + SUBSECTION_PAD_TOP + rowsTotalH + SUBSECTION_PAD_BOTTOM;

    measured.push({
      subsection,
      assigned,
      collapsed,
      rows,
      contentWidth: widestRow,
      height: totalHeight,
      status,
    });
  }

  // Arrange subsections into 1, 2, or 3 parallel vertical stacks underneath the top Lead.
  const colCount = measured.length <= 1 ? 1 : measured.length === 2 ? 2 : 3;
  const columns: Array<Array<MeasuredSubsection & { readonly contentWidth: number }>> = Array.from(
    { length: colCount },
    () => [],
  );
  for (let i = 0; i < measured.length; i += 1) {
    columns[i % colCount]!.push(measured[i]!);
  }

  const colWidths = columns.map((colItems) => {
    let widest = SUBSECTION_MIN_WIDTH - SUBSECTION_PAD_X * 2;
    for (const item of colItems) {
      widest = Math.max(widest, item.contentWidth);
    }
    return widest + SUBSECTION_PAD_X * 2;
  });

  const colXPositions: number[] = [];
  let cursorX = CANVAS_PADDING + COLUMN_RAIL_OFFSET;
  for (let col = 0; col < colCount; col += 1) {
    colXPositions.push(cursorX);
    cursorX += colWidths[col]! + SUBSECTION_COL_GAP;
  }
  const gridLeft = colXPositions[0]!;
  const gridRight = colXPositions[colCount - 1]! + colWidths[colCount - 1]!;
  const totalGridWidth = gridRight - gridLeft;

  const leadWidth = Math.min(280, Math.max(COMPACT_LEAD_WIDTH, totalGridWidth));
  const leadX = gridLeft + Math.round((totalGridWidth - leadWidth) / 2);
  const leadY = CANVAS_PADDING;

  const positioned = new Map<string, TerminalLayoutNode>();
  const layoutSubsections: TerminalLayoutSubsection[] = [];
  const layoutEdges: TerminalLayoutEdge[] = [];
  const subsectionColumnMap = new Map<string, number>();

  const placeCompactSubtree = (
    nodeId: string,
    x: number,
    topY: number,
    subsectionId: string,
    isChild: boolean,
    visited: Set<string>,
  ) => {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    const node = nodeLookup.get(nodeId);
    if (!node) return;
    const dim = measureCompactSubtree(nodeId, new Set());
    const y = topY + (dim.height - COMPACT_AGENT_HEIGHT) / 2;
    positioned.set(nodeId, {
      node,
      x,
      y,
      width: COMPACT_AGENT_WIDTH,
      height: COMPACT_AGENT_HEIGHT,
      boxHeight: COMPACT_AGENT_BOX_H,
      portOffsetY: COMPACT_AGENT_PORT_Y,
      subsectionId,
      compact: true,
      showLeftPort: isChild,
      showBottomPort: false,
    });

    if (node.childIds.length === 0) return;
    let childrenTotalH = 0;
    const childDims = node.childIds.map((childId, idx) => {
      const d = measureCompactSubtree(childId, new Set());
      if (idx > 0) childrenTotalH += AGENT_V_GAP;
      childrenTotalH += d.height;
      return { childId, height: d.height };
    });
    let childY = topY + Math.max(0, (dim.height - childrenTotalH) / 2);
    const nextX = x + COMPACT_AGENT_WIDTH + CHILD_H_GAP;
    for (const child of childDims) {
      placeCompactSubtree(child.childId, nextX, childY, subsectionId, true, visited);
      childY += child.height + AGENT_V_GAP;
    }
  };

  const leadLayout: TerminalLayoutNode = {
    node: root,
    x: leadX,
    y: leadY,
    width: leadWidth,
    height: COMPACT_LEAD_HEIGHT,
    boxHeight: COMPACT_LEAD_BOX_H,
    portOffsetY: COMPACT_LEAD_PORT_Y,
    subsectionId: null,
    compact: true,
    showLeftPort: false,
    showBottomPort: true,
  };
  positioned.set(root.id, leadLayout);

  const stackStartY = leadY + COMPACT_LEAD_HEIGHT + LEAD_TO_SUB_V_GAP;
  const colBottomYs: number[] = [];

  for (let col = 0; col < colCount; col += 1) {
    const colItems = columns[col]!;
    const colX = colXPositions[col]!;
    const colW = colWidths[col]!;
    let cursorY = stackStartY;

    for (let i = 0; i < colItems.length; i += 1) {
      const item = colItems[i]!;
      if (i > 0) cursorY += SUBSECTION_STACK_GAP;

      subsectionColumnMap.set(item.subsection.id, col);
      layoutSubsections.push({
        subsection: item.subsection,
        x: colX,
        y: cursorY,
        width: colW,
        height: item.height,
        headerHeight:
          item.assigned.length === 0 || item.collapsed ? item.height : SUBSECTION_HEADER_H,
        agentCount: item.assigned.length,
        status: item.status,
        collapsed: item.collapsed,
      });

      if (!item.collapsed && item.rows.length > 0) {
        let rowY = cursorY + SUBSECTION_HEADER_H + SUBSECTION_PAD_TOP;
        for (const row of item.rows) {
          let cellX = colX + SUBSECTION_PAD_X;
          for (const cell of row.items) {
            const cellTopY = rowY + Math.max(0, (row.height - cell.height) / 2);
            placeCompactSubtree(
              cell.agent.id,
              cellX,
              cellTopY,
              item.subsection.id,
              false,
              new Set(),
            );
            cellX += cell.width + AGENT_H_GAP;
          }
          rowY += row.height + AGENT_V_GAP;
        }
      }

      cursorY += item.height;
    }
    colBottomYs.push(cursorY);
  }

  const subsectionOrder = new Map(config.subsections.map((sub, index) => [sub.id, index] as const));
  layoutSubsections.sort(
    (left, right) =>
      (subsectionOrder.get(left.subsection.id) ?? 0) -
      (subsectionOrder.get(right.subsection.id) ?? 0),
  );

  const leadFromX = leadLayout.x + leadLayout.width / 2;
  const leadFromY = leadLayout.y + COMPACT_LEAD_SUMMARY_H + COMPACT_LEAD_BOX_H;
  const busY = leadLayout.y + COMPACT_LEAD_HEIGHT + 14;

  // Flowing lines: top Lead -> horizontal bus -> each column's left rail -> every stacked subsection
  for (const subItem of layoutSubsections) {
    const col = subsectionColumnMap.get(subItem.subsection.id) ?? 0;
    const railX = colXPositions[col]! - COLUMN_RAIL_OFFSET;
    const subInX = subItem.x;
    const subPortY = subItem.y + subItem.height / 2;
    layoutEdges.push({
      edge: {
        id: `${root.id}->${subItem.subsection.id}`,
        fromId: root.id,
        toId: subItem.subsection.id,
        status: subItem.status,
        label: subItem.subsection.controller.kind === "user" ? "manual" : null,
      },
      path: columnRailEdgePath(leadFromX, leadFromY, busY, railX, subInX, subPortY),
      fromX: leadFromX,
      fromY: leadFromY,
      toX: subInX,
      toY: subPortY,
    });
  }

  // Flowing lines inside subsections: Parent agent -> Nested child agents
  for (const edge of tree.edges) {
    if (edge.fromId === root.id) continue;
    const from = positioned.get(edge.fromId);
    const to = positioned.get(edge.toId);
    if (!from || !to) continue;
    const fromX = from.x + from.width;
    const fromY = from.y + from.portOffsetY;
    const toX = to.x;
    const toY = to.y + to.portOffsetY;
    layoutEdges.push({
      edge,
      path: bezierEdgePath(fromX, fromY, toX, toY),
      fromX,
      fromY,
      toX,
      toY,
    });
  }

  // Place "+ subsection" cleanly at the bottom of the shortest column.
  let shortestCol = 0;
  for (let col = 1; col < colCount; col += 1) {
    if (colBottomYs[col]! < colBottomYs[shortestCol]!) {
      shortestCol = col;
    }
  }
  const addSubsectionAnchor = {
    x: colXPositions[shortestCol]!,
    y: colBottomYs[shortestCol]! + 12,
  };

  const layoutNodes = [...positioned.values()];
  const maxColBottom = Math.max(...colBottomYs, addSubsectionAnchor.y + 28);
  const maxX = Math.max(gridRight, leadX + leadWidth) + CANVAS_PADDING;
  const maxY = maxColBottom + CANVAS_PADDING;

  return {
    nodes: layoutNodes,
    subsections: layoutSubsections,
    edges: layoutEdges,
    width: maxX,
    height: maxY,
    nodeById: positioned,
    addSubsectionAnchor,
  };
}

export function fitTerminalLayout(
  layout: Pick<TerminalGraphLayout, "width" | "height">,
  viewportWidth: number,
  viewportHeight: number,
): TerminalViewportTransform {
  if (viewportWidth <= 0 || viewportHeight <= 0 || layout.width <= 0 || layout.height <= 0) {
    return { x: 0, y: 0, scale: 1 };
  }
  const scaleX = (viewportWidth - 32) / layout.width;
  const scaleY = (viewportHeight - 32) / layout.height;
  const scale = Math.max(MIN_ZOOM, Math.min(1, Math.min(scaleX, scaleY)));
  const x = Math.max(16, Math.round((viewportWidth - layout.width * scale) / 2));
  const y = Math.max(16, Math.round((viewportHeight - layout.height * scale) / 2));
  return { x, y, scale };
}

export function zoomTerminalTransform(
  current: TerminalViewportTransform,
  nextScale: number,
  anchorX: number,
  anchorY: number,
): TerminalViewportTransform {
  const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextScale));
  if (clamped === current.scale) return current;
  const ratio = clamped / current.scale;
  return {
    scale: clamped,
    x: anchorX - (anchorX - current.x) * ratio,
    y: anchorY - (anchorY - current.y) * ratio,
  };
}
