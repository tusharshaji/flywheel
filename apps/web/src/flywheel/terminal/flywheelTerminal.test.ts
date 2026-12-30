import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildTaskTree,
  fitTerminalLayout,
  layoutTerminalForest,
  layoutWorkflowHome,
  parseRoleAndTitle,
  pruneCompletedSubagents,
  threadNodeId,
  zoomTerminalTransform,
} from "./flywheelTerminalGraph";
import {
  buildTerminalStreamBlocks,
  extractNodeViewportLines,
  terminalStreamTailSignature,
} from "./flywheelTerminalStream";
import {
  createDefaultWorkflowConfig,
  inferWorkflowStyle,
  resolveAgentSubsectionId,
  sanitizePersistedWorkflowConfigs,
} from "./flywheelTerminalWorkflow";

const ENV = EnvironmentId.make("env-1");
const PROJECT = ProjectId.make("proj-1");
const T_ROOT = ThreadId.make("thread-root");
const T_CHILD_1 = ThreadId.make("thread-child-1");
const T_CHILD_2 = ThreadId.make("thread-child-2");
const T_GRANDCHILD = ThreadId.make("thread-grandchild");

function makeShell(
  overrides: Partial<OrchestrationV2ThreadShell> & { id: ThreadId },
): OrchestrationV2ThreadShell {
  const now = DateTime.makeUnsafe("2026-12-30T00:00:00.000Z");
  return {
    id: overrides.id,
    projectId: PROJECT,
    title: overrides.title ?? "Task",
    modelSelection: overrides.modelSelection ?? {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-5-6",
    },
    runtimeMode: "auto",
    interactionMode: "default",
    branch: overrides.branch ?? "main",
    worktreePath: overrides.worktreePath ?? null,
    status: overrides.status ?? "idle",
    activeRunId: overrides.activeRunId ?? null,
    latestRunId: overrides.latestRunId ?? RunId.make("run-1"),
    activityRunStatus: overrides.activityRunStatus ?? null,
    activityRunStartedAt: overrides.activityRunStartedAt ?? null,
    latestRunRequestedAt: now,
    latestRunStartedAt: now,
    latestRunCompletedAt: overrides.latestRunCompletedAt ?? null,
    pendingRuntimeRequest: overrides.pendingRuntimeRequest ?? null,
    pendingBackgroundTasks: [],
    runningSubagentCount: 0,
    unread: false,
    pinned: false,
    pinnedOrderKey: null,
    activeOrderKey: null,
    archivedAt: null,
    settledAt: null,
    snoozedUntil: null,
    autoSettle: false,
    tags: [],
    group: null,
    pullRequests: [],
    issues: [],
    lineage: overrides.lineage ?? {
      parentThreadId: null,
      rootThreadId: overrides.id,
      relationshipToParent: null,
    },
    creationSource: "web",
    createdBy: "user",
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    lastVisitedAt: null,
    ...(overrides as object),
  } as unknown as OrchestrationV2ThreadShell;
}

function wrapProjectedItem(
  position: number,
  item: OrchestrationV2TurnItem,
): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility: "local",
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  };
}

describe("flywheelTerminalGraph", () => {
  it("parses role prefixes cleanly", () => {
    expect(parseRoleAndTitle("Reviewer: check multi-account fixes", "SUBAGENT")).toEqual({
      role: "Reviewer",
      title: "check multi-account fixes",
    });
    expect(parseRoleAndTitle("Investigate websocket latency", "SUBAGENT")).toEqual({
      role: "SUBAGENT",
      title: "Investigate websocket latency",
    });
  });

  it("builds and lays out a nested task + subagent tree with Bezier pipes", () => {
    const root = makeShell({
      id: T_ROOT,
      title: "Ship Flywheel Terminal UI",
      activeRunId: RunId.make("run-root"),
      status: "running",
    });
    const child1 = makeShell({
      id: T_CHILD_1,
      title: "UI specialist: design flowy node cards",
      activeRunId: RunId.make("run-c1"),
      status: "running",
      createdAt: DateTime.makeUnsafe("2026-12-30T00:01:00.000Z"),
      lineage: {
        parentThreadId: T_ROOT,
        rootThreadId: T_ROOT,
        relationshipToParent: "subagent",
      },
    });
    const child2 = makeShell({
      id: T_CHILD_2,
      title: "Reviewer: audit server delegation",
      worktreePath: "/tmp/wt-review",
      status: "idle",
      createdAt: DateTime.makeUnsafe("2026-12-30T00:02:00.000Z"),
      lineage: {
        parentThreadId: T_ROOT,
        rootThreadId: T_ROOT,
        relationshipToParent: "subagent",
      },
    });
    const grandchild = makeShell({
      id: T_GRANDCHILD,
      title: "Quality engineer: run vitest checks",
      status: "running",
      activeRunId: RunId.make("run-gc1"),
      createdAt: DateTime.makeUnsafe("2026-12-30T00:03:00.000Z"),
      lineage: {
        parentThreadId: T_CHILD_1,
        rootThreadId: T_ROOT,
        relationshipToParent: "subagent",
      },
    });

    const tree = buildTaskTree({
      environmentId: ENV,
      rootShell: root,
      rootProjection: null,
      flywheelRun: null,
      descendantShells: [grandchild, child2, child1],
    });
    const layout = layoutTerminalForest([tree]);

    expect(layout.nodes).toHaveLength(4);
    expect(layout.edges).toHaveLength(3);

    const rootPos = layout.nodeById.get(threadNodeId(ENV, T_ROOT))!;
    const child1Pos = layout.nodeById.get(threadNodeId(ENV, T_CHILD_1))!;
    const child2Pos = layout.nodeById.get(threadNodeId(ENV, T_CHILD_2))!;
    const gcPos = layout.nodeById.get(threadNodeId(ENV, T_GRANDCHILD))!;

    expect(rootPos.x).toBeLessThan(child1Pos.x);
    expect(child1Pos.x).toBe(child2Pos.x);
    expect(child1Pos.x).toBeLessThan(gcPos.x);
    expect(child1Pos.y).toBeLessThan(child2Pos.y);

    const wtEdge = layout.edges.find((e) => e.edge.toId === threadNodeId(ENV, T_CHILD_2));
    expect(wtEdge?.edge.label).toBe("worktree");
    expect(wtEdge?.path.startsWith("M ")).toBe(true);

    const fitted = fitTerminalLayout(layout, 1200, 800);
    expect(fitted.scale).toBeGreaterThan(0);
    expect(fitted.scale).toBeLessThanOrEqual(1);

    const zoomed = zoomTerminalTransform(fitted, fitted.scale * 1.25, 400, 300);
    expect(zoomed.scale).toBeGreaterThan(fitted.scale);
  });
});

describe("flywheelTerminalStream", () => {
  it("converts thinking, commands, edits, and output into Claude Code terminal blocks", () => {
    const now = DateTime.makeUnsafe("2026-12-30T00:05:00.000Z");
    const base = {
      threadId: T_CHILD_1,
      runId: RunId.make("run-c1"),
      nodeId: NodeId.make("node-1"),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
    };
    const items: OrchestrationV2ProjectedTurnItem[] = [
      wrapProjectedItem(0, {
        ...base,
        id: TurnItemId.make("item-1"),
        ordinal: 1,
        status: "completed",
        title: null,
        type: "user_message",
        messageId: MessageId.make("msg-1"),
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        text: "Inspect Orchestrator delegation guards",
        attachments: [],
      }),
      wrapProjectedItem(1, {
        ...base,
        id: TurnItemId.make("item-2"),
        ordinal: 2,
        status: "running",
        title: null,
        type: "reasoning",
        text: "Checking dispatchDelegatedTaskRequest in Orchestrator.ts...",
        streaming: true,
      }),
      wrapProjectedItem(2, {
        ...base,
        id: TurnItemId.make("item-3"),
        ordinal: 3,
        status: "completed",
        title: null,
        type: "command_execution",
        input: "vp test run apps/web/src/flywheel/terminal/flywheelTerminal.test.ts",
        output: "PASS 2 tests",
        exitCode: 0,
      }),
      wrapProjectedItem(3, {
        ...base,
        id: TurnItemId.make("item-4"),
        ordinal: 4,
        status: "completed",
        title: null,
        type: "file_change",
        fileName: "apps/server/src/orchestration-v2/Orchestrator.ts",
        additions: 13,
        deletions: 3,
        operation: "edit",
      }),
    ];

    const blocks = buildTerminalStreamBlocks(items);
    expect(blocks.map((b) => b.kind)).toEqual(["prompt", "thinking", "command", "file_change"]);
    expect(terminalStreamTailSignature(blocks)).toContain("4:");
    const viewportLines = extractNodeViewportLines(items, null, 3);
    expect(viewportLines.some((line) => line.includes("Orchestrator.ts"))).toBe(true);
  });
});

describe("flywheelTerminalWorkflow", () => {
  it("infers task workflow style, wires lead -> subsections -> agents, and sanitizes persisted configs", () => {
    expect(inferWorkflowStyle(null, "Fix crash on reconnect")).toBe("debugging");
    expect(inferWorkflowStyle(null, "Research websocket framing")).toBe("research");
    expect(inferWorkflowStyle(null, "Build experimental workflow canvas")).toBe("frontend");

    const sanitized = sanitizePersistedWorkflowConfigs({
      bad: "not-an-object",
      ok: {
        style: "invalid-style",
        subsections: [
          { id: "sub:a", name: "alpha", controller: { kind: "user" } },
          { id: "sub:a", name: "dup", controller: { kind: "lead" } },
          { id: "", name: "empty", controller: { kind: "lead" } },
        ],
        assignments: { n1: "sub:a", n2: "sub:missing" },
        collapsedIds: ["sub:a", "sub:missing"],
      },
    });
    expect(sanitized.bad).toBeUndefined();
    expect(sanitized.ok?.style).toBe("fullStack");
    expect(sanitized.ok?.subsections).toHaveLength(1);
    expect(sanitized.ok?.assignments).toEqual({ n1: "sub:a" });
    expect(sanitized.ok?.collapsedIds).toEqual(["sub:a"]);

    const config = createDefaultWorkflowConfig("fullStack");
    const root = makeShell({
      id: T_ROOT,
      title: "Ship Flywheel workflow home",
      status: "running",
      activeRunId: RunId.make("run-root"),
    });
    const uiChild = makeShell({
      id: T_CHILD_1,
      title: "UI specialist: draw TouchDesigner operator tiles",
      status: "running",
      activeRunId: RunId.make("run-ui"),
      lineage: {
        parentThreadId: T_ROOT,
        rootThreadId: T_ROOT,
        relationshipToParent: "subagent",
      },
    });
    const reviewChild = makeShell({
      id: T_CHILD_2,
      title: "Reviewer: audit workflow control routing",
      status: "idle",
      lineage: {
        parentThreadId: T_ROOT,
        rootThreadId: T_ROOT,
        relationshipToParent: "subagent",
      },
    });

    const tree = buildTaskTree({
      environmentId: ENV,
      rootShell: root,
      rootProjection: null,
      flywheelRun: null,
      descendantShells: [uiChild, reviewChild],
    });
    const layout = layoutWorkflowHome(tree, config);

    expect(layout.subsections.map((s) => s.subsection.name)).toEqual([
      "design",
      "backend",
      "frontend",
      "verify",
      "review",
    ]);
    expect(layout.addSubsectionAnchor).not.toBeNull();

    const uiPos = layout.nodeById.get(threadNodeId(ENV, T_CHILD_1))!;
    const reviewPos = layout.nodeById.get(threadNodeId(ENV, T_CHILD_2))!;
    const leadPos = layout.nodeById.get(threadNodeId(ENV, T_ROOT))!;
    const designSub = layout.subsections.find((s) => s.subsection.id === "sub:design")!;
    const backendSub = layout.subsections.find((s) => s.subsection.id === "sub:backend")!;
    const frontendSub = layout.subsections.find((s) => s.subsection.id === "sub:frontend")!;
    const verifySub = layout.subsections.find((s) => s.subsection.id === "sub:verify")!;
    const reviewSub = layout.subsections.find((s) => s.subsection.id === "sub:review")!;

    expect(uiPos.subsectionId).toBe("sub:design");
    expect(reviewPos.subsectionId).toBe("sub:review");
    // Lead sits at the top above the 3 parallel subsection columns.
    expect(leadPos.y + leadPos.height).toBeLessThan(designSub.y);
    expect(designSub.x).toBeLessThan(backendSub.x);
    expect(backendSub.x).toBeLessThan(frontendSub.x);
    // Column 0 stacks design -> verify; Column 1 stacks backend -> review.
    expect(verifySub.x).toBe(designSub.x);
    expect(verifySub.y).toBeGreaterThan(designSub.y + designSub.height);
    expect(reviewSub.x).toBe(backendSub.x);
    expect(reviewSub.y).toBeGreaterThan(backendSub.y + backendSub.height);
    // Agents sit cleanly inside their subsection rooms.
    expect(uiPos.x).toBeGreaterThan(designSub.x);
    expect(uiPos.x + uiPos.width).toBeLessThan(designSub.x + designSub.width);
    expect(uiPos.y).toBeGreaterThan(designSub.y);
    expect(reviewPos.y).toBeGreaterThan(reviewSub.y);

    // Lead connects to all 5 subsections across the 3 columns.
    expect(layout.edges).toHaveLength(5);

    // Completed subagents are removed from the live tree when pruning finished work.
    const pruned = pruneCompletedSubagents(tree, true);
    expect(pruned.hiddenCount).toBe(1);
    expect(pruned.tree.nodes.map((n) => n.id)).toEqual([
      threadNodeId(ENV, T_ROOT),
      threadNodeId(ENV, T_CHILD_1),
    ]);

    // Explicit assignment overrides keyword matching.
    const reassigned = resolveAgentSubsectionId(
      { id: threadNodeId(ENV, T_CHILD_2), role: "Reviewer", title: "audit workflow" },
      { ...config, assignments: { [threadNodeId(ENV, T_CHILD_2)]: "sub:backend" } },
    );
    expect(reassigned).toBe("sub:backend");
  });
});
