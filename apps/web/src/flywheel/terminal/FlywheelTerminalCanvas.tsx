import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, type ProviderInstanceId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";

import { toastManager } from "~/components/ui/toast";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { useThreadVisibleTurnItems } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { describeSelection } from "../flywheelSend";
import {
  fitTerminalLayout,
  MAX_ZOOM,
  MIN_ZOOM,
  zoomTerminalTransform,
  type TerminalGraphLayout,
  type TerminalLayoutNode,
  type TerminalLayoutSubsection,
  type TerminalMapNode,
  type TerminalNodeStatus,
  type TerminalViewportTransform,
} from "./flywheelTerminalGraph";
import { extractNodeViewportLines } from "./flywheelTerminalStream";
import { formatControllerLabel, type TerminalWorkflowSubsection } from "./flywheelTerminalWorkflow";

function edgeStrokeColor(status: TerminalNodeStatus, highlighted: boolean): string {
  if (status === "failed") return "#c96868";
  if (highlighted || status === "running") return "#999999";
  return "#2e2e2e";
}

function NodeTextViewport(props: {
  readonly node: TerminalMapNode;
  readonly subscribeLive: boolean;
  readonly compact: boolean;
}) {
  const gt = useGT();
  const threadRef =
    props.subscribeLive && props.node.threadId !== null
      ? scopeThreadRef(props.node.environmentId, props.node.threadId)
      : null;
  const items = useThreadVisibleTurnItems(threadRef);
  const rawLines = extractNodeViewportLines(
    threadRef !== null ? items : null,
    props.node.progress ?? props.node.result ?? props.node.prompt,
    props.compact ? 3 : 4,
  );
  const normalizedTitle = props.node.title.trim();
  const lines = rawLines.filter((line) => line.trim() !== normalizedTitle);
  const numbered = lines.map((text, i) => ({ key: `${i}:${text.slice(0, 12)}`, text }));

  const statusText =
    props.node.status === "running"
      ? gt`running…`
      : props.node.status === "completed"
        ? gt`done`
        : props.node.status === "waiting"
          ? gt`waiting`
          : props.node.status === "needs_you"
            ? gt`needs you`
            : props.node.status === "paused"
              ? gt`paused`
              : props.node.status === "failed"
                ? gt`failed`
                : gt`idle`;

  return (
    <div
      className={cn(
        "flex h-full min-h-0 flex-col justify-start overflow-hidden text-3xs leading-snug text-term-muted",
        props.compact ? "px-2 py-1.5" : "px-2.5 py-2 leading-relaxed",
      )}
    >
      {numbered.length === 1 ? (
        <div
          className={cn(
            "break-words text-term-muted",
            props.compact ? "line-clamp-3" : "line-clamp-4",
          )}
        >
          {numbered[0]!.text}
        </div>
      ) : numbered.length > 1 ? (
        <div className="space-y-0.5 overflow-hidden">
          {numbered.map((line) => (
            <div key={line.key} className="truncate text-term-muted">
              {line.text}
            </div>
          ))}
        </div>
      ) : (
        <div className="text-term-dim italic">{statusText}</div>
      )}
    </div>
  );
}

function SubsectionRoom(props: {
  readonly item: TerminalLayoutSubsection;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly highlighted: boolean;
  readonly canOperate: boolean;
  readonly onEdit: (subsection: TerminalWorkflowSubsection) => void;
  readonly onAttach: (subsection: TerminalWorkflowSubsection) => void;
  readonly onToggleCollapse: (subsectionId: string) => void;
}) {
  const gt = useGT();
  const { subsection } = props.item;
  const isRunning = props.item.status === "running";
  const isFailed = props.item.status === "failed";
  const isCompactBar = props.item.agentCount === 0 || props.item.collapsed;
  const controllerLabel = formatControllerLabel(
    subsection.controller,
    (selection) => {
      const described = describeSelection(props.entries, selection);
      return `${described.providerLabel.toLowerCase()} · ${described.modelLabel}`;
    },
    { lead: gt`lead`, user: gt`you` },
  );

  return (
    <div
      data-terminal-node={subsection.id}
      style={{
        left: `${props.item.x}px`,
        top: `${props.item.y}px`,
        width: `${props.item.width}px`,
        height: `${props.item.height}px`,
      }}
      className={cn(
        "pointer-events-none absolute border bg-term-bg font-mono select-none transition-colors",
        isFailed
          ? "border-term-rose/70"
          : props.highlighted
            ? "border-term-muted"
            : isRunning
              ? "border-term-dim"
              : "border-term-border",
      )}
    >
      {/* Left input connector stub receiving the flowing wire from Lead */}
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 -left-1.5 h-3 w-1.5 -translate-y-1/2 border border-term-border bg-term-bg"
      />

      {/* Interactive single-line subsection header bar */}
      <div
        style={{ height: `${props.item.headerHeight}px` }}
        className={cn(
          "pointer-events-auto flex items-center justify-between gap-2 px-2.5 text-2xs",
          !isCompactBar && "border-b border-term-border/70",
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {props.item.agentCount > 0 ? (
            <button
              type="button"
              onClick={() => props.onToggleCollapse(subsection.id)}
              aria-label={
                props.item.collapsed
                  ? gt`Expand ${{ name: subsection.name }}`
                  : gt`Collapse ${{ name: subsection.name }}`
              }
              className="text-3xs text-term-dim hover:text-term-ink"
            >
              {props.item.collapsed ? "▸" : "▾"}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={gt`Subsection ${{ name: subsection.name }}, controlled by ${{ controller: controllerLabel }}`}
            onClick={() => props.onEdit(subsection)}
            className="flex min-w-0 items-center gap-1.5 truncate text-left hover:text-term-ink"
          >
            {isRunning ? <span className="text-3xs text-term-ink">{"●"}</span> : null}
            <span className="truncate font-semibold text-term-ink">{subsection.name}</span>
            {props.item.agentCount > 0 ? (
              <span className="shrink-0 text-3xs text-term-dim tabular-nums">
                {props.item.agentCount}
              </span>
            ) : null}
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => props.onEdit(subsection)}
            className="max-w-44 truncate text-3xs text-term-dim hover:text-term-ink"
          >
            {gt`ctrl: ${{ controller: controllerLabel }}`}
          </button>
          {props.canOperate ? (
            <button
              type="button"
              aria-label={gt`Attach agent to ${{ name: subsection.name }}`}
              onClick={() => props.onAttach(subsection)}
              className="text-2xs text-term-dim hover:text-term-ink"
            >
              {"+"}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function OperatorTile(props: {
  readonly item: TerminalLayoutNode;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly selected: boolean;
  readonly onSelect: (node: TerminalMapNode) => void;
  readonly onDiveIn: (node: TerminalMapNode) => void;
  readonly onAttachProvider: (node: TerminalMapNode, instanceId: ProviderInstanceId | null) => void;
}) {
  const gt = useGT();
  const { node } = props.item;
  const [stopping, setStopping] = useState(false);
  const canOperate = useEnvironmentScope(node.environmentId, AuthOrchestrationOperateScope);
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });

  const described = node.modelSelection
    ? describeSelection(props.entries, node.modelSelection)
    : null;
  const isRunning = node.status === "running";
  const isFailed = node.status === "failed";
  const canStop =
    (isRunning || node.status === "waiting") && node.stopTarget !== null && canOperate;

  const handleStop = async () => {
    if (stopping || !canOperate || node.stopTarget === null) return;
    setStopping(true);
    const result = await interruptTurn({
      environmentId: node.environmentId,
      input: node.stopTarget.input,
    });
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not stop agent` });
    }
    setStopping(false);
  };

  return (
    <div
      data-terminal-node={node.id}
      style={{
        left: `${props.item.x}px`,
        top: `${props.item.y}px`,
        width: `${props.item.width}px`,
      }}
      className="group absolute z-20 font-mono select-none"
    >
      {/* Task summary cleanly over each agent */}
      <div
        className={cn(
          "truncate font-medium text-term-ink",
          props.item.compact ? "h-4.5 pb-0.5 text-3xs" : "h-6 pb-1 text-2xs",
        )}
      >
        {node.title}
      </div>

      {/* TouchDesigner-style operator viewport */}
      <div
        role="button"
        tabIndex={0}
        aria-label={gt`${{ role: node.role }}: ${{ title: node.title }}`}
        onClick={() => props.onSelect(node)}
        onDoubleClick={() => props.onDiveIn(node)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            props.onSelect(node);
          }
        }}
        style={{ height: `${props.item.boxHeight}px` }}
        className={cn(
          "relative w-full border bg-term-bg transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-term-ink",
          isFailed
            ? "border-term-rose"
            : props.selected
              ? "border-term-ink"
              : isRunning
                ? "border-term-muted"
                : "border-term-border group-hover:border-term-dim",
        )}
      >
        {/* Left input connector stub */}
        {props.item.showLeftPort ? (
          <span
            aria-hidden
            className="pointer-events-none absolute top-1/2 -left-1.5 h-3 w-1.5 -translate-y-1/2 border border-term-border bg-term-bg"
          />
        ) : null}

        {/* Bottom output connector stub on top-anchored Lead */}
        {props.item.showBottomPort ? (
          <span
            aria-hidden
            className="pointer-events-none absolute -bottom-1.5 left-1/2 h-1.5 w-3 -translate-x-1/2 border border-term-border bg-term-bg"
          />
        ) : null}

        {/* Live flowing text viewport */}
        <NodeTextViewport
          node={node}
          subscribeLive={isRunning || props.selected}
          compact={props.item.compact}
        />

        {/* Subtle stop control only when server supports stopping this node */}
        {canStop ? (
          <button
            type="button"
            disabled={stopping}
            onClick={(event) => {
              event.stopPropagation();
              void handleStop();
            }}
            aria-label={gt`Stop agent`}
            className="absolute top-1 right-1.5 text-3xs text-term-muted opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:text-term-rose"
          >
            {"■"}
          </button>
        ) : null}

        {/* Right output connector pin — click to wire a new provider operator */}
        {node.canDelegate && canOperate ? (
          <button
            type="button"
            aria-label={gt`Attach provider to ${{ title: node.title }}`}
            onClick={(event) => {
              event.stopPropagation();
              props.onAttachProvider(node, null);
            }}
            className="absolute top-1/2 -right-2.5 flex size-4 -translate-y-1/2 items-center justify-center border border-term-border bg-term-bg text-3xs text-term-dim transition-colors hover:border-term-ink hover:text-term-ink"
          >
            {"+"}
          </button>
        ) : null}
      </div>

      {/* Single quiet TouchDesigner operator label underneath */}
      <div className="mt-1 flex items-baseline justify-between gap-2 px-0.5 text-3xs">
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          {isRunning ? <span className="text-term-ink">{"●"}</span> : null}
          <span className={cn("truncate", props.selected ? "text-term-ink" : "text-term-muted")}>
            {node.role.toLowerCase()}
          </span>
        </span>
        {described ? (
          <span className="shrink-0 truncate text-term-dim">{described.modelLabel}</span>
        ) : null}
      </div>
    </div>
  );
}

export function FlywheelTerminalCanvas(props: {
  readonly layout: TerminalGraphLayout;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly selectedNodeId: string | null;
  readonly canOperate: boolean;
  readonly fitRequestKey: number;
  readonly onSelectNode: (node: TerminalMapNode) => void;
  readonly onDiveInNode: (node: TerminalMapNode) => void;
  readonly onAttachProvider: (node: TerminalMapNode, instanceId: ProviderInstanceId | null) => void;
  readonly onEditSubsection?: (subsection: TerminalWorkflowSubsection) => void;
  readonly onAttachToSubsection?: (subsection: TerminalWorkflowSubsection) => void;
  readonly onToggleSubsectionCollapse?: (subsectionId: string) => void;
  readonly onAddSubsection?: () => void;
  readonly onOpenCreateMenu: () => void;
}) {
  const gt = useGT();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [transform, setTransform] = useState<TerminalViewportTransform>({ x: 32, y: 32, scale: 1 });
  const [panning, setPanning] = useState(false);
  const panOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const lastFitKeyRef = useRef<string>("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes canvas size to keep network fitted
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      setViewport({ width: el.clientWidth, height: el.clientHeight });
    };
    measure();
    return observeResize([el], measure);
  }, []);

  const widthBucket = Math.round(viewport.width / 80);
  const heightBucket = Math.round(viewport.height / 80);
  const autoFitKey = `${props.fitRequestKey}:${props.layout.nodes.length}:${props.layout.subsections.length}:${props.layout.width}x${props.layout.height}:${widthBucket}x${heightBucket}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-fits canvas when topology or split pane size changes
  useEffect(() => {
    if (viewport.width <= 0 || viewport.height <= 0) return;
    if (lastFitKeyRef.current === autoFitKey) return;
    lastFitKeyRef.current = autoFitKey;
    setTransform(fitTerminalLayout(props.layout, viewport.width, viewport.height));
  }, [autoFitKey, props.layout, viewport.width, viewport.height]);

  const handleFit = () => {
    if (viewport.width <= 0 || viewport.height <= 0) return;
    setTransform(fitTerminalLayout(props.layout, viewport.width, viewport.height));
  };

  const handleZoomStep = (delta: number) => {
    const cx = viewport.width / 2;
    const cy = viewport.height / 2;
    setTransform((current) => zoomTerminalTransform(current, current.scale + delta, cx, cy));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches non-passive wheel listener for canvas pan and zoom
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const rect = el.getBoundingClientRect();
        const anchorX = event.clientX - rect.left;
        const anchorY = event.clientY - rect.top;
        const factor = event.deltaY < 0 ? 1.1 : 0.9;
        setTransform((current) =>
          zoomTerminalTransform(current, current.scale * factor, anchorX, anchorY),
        );
        return;
      }
      setTransform((current) => ({
        ...current,
        x: current.x - event.deltaX,
        y: current.y - event.deltaY,
      }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (
      (event.target as HTMLElement).closest(
        "[data-terminal-node], [data-terminal-control], button, a, input, select, textarea",
      )
    ) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    panOriginRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: transform.x,
      originY: transform.y,
    };
    setPanning(true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const pan = panOriginRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    setTransform((current) => ({
      ...current,
      x: pan.originX + (event.clientX - pan.startX),
      y: pan.originY + (event.clientY - pan.startY),
    }));
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (panOriginRef.current?.pointerId === event.pointerId) {
      panOriginRef.current = null;
      setPanning(false);
    }
  };

  const selectedSubsectionId =
    props.selectedNodeId !== null
      ? (props.layout.nodeById.get(props.selectedNodeId)?.subsectionId ?? null)
      : null;

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={(event) => {
        if (
          (event.target as HTMLElement).closest("[data-terminal-node], [data-terminal-control]")
        ) {
          return;
        }
        props.onOpenCreateMenu();
      }}
      className={cn(
        "relative min-h-0 flex-1 touch-none overflow-hidden bg-term-bg",
        panning ? "cursor-grabbing" : "cursor-default",
      )}
    >
      <div
        style={{
          width: `${props.layout.width}px`,
          height: `${props.layout.height}px`,
          transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`,
          transformOrigin: "0 0",
        }}
        className="relative will-change-transform"
      >
        {props.layout.subsections.map((item) => (
          <SubsectionRoom
            key={item.subsection.id}
            item={item}
            entries={props.entries}
            highlighted={selectedSubsectionId === item.subsection.id}
            canOperate={props.canOperate}
            onEdit={(sub) => props.onEditSubsection?.(sub)}
            onAttach={(sub) => props.onAttachToSubsection?.(sub)}
            onToggleCollapse={(subId) => props.onToggleSubsectionCollapse?.(subId)}
          />
        ))}

        {/* Clean TouchDesigner flowing monochrome wires */}
        <svg
          width={props.layout.width}
          height={props.layout.height}
          className="pointer-events-none absolute inset-0 z-10 overflow-visible"
          aria-hidden
        >
          {props.layout.edges.map((item) => {
            const highlighted =
              props.selectedNodeId === item.edge.fromId ||
              props.selectedNodeId === item.edge.toId ||
              (selectedSubsectionId !== null && item.edge.toId === selectedSubsectionId);
            const stroke = edgeStrokeColor(item.edge.status, highlighted);
            const dashed =
              item.edge.label === "manual" ||
              item.edge.label === "native" ||
              item.edge.status === "waiting";
            const activeFlow = item.edge.status === "running";
            return (
              <g key={item.edge.id}>
                <path
                  d={item.path}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={highlighted || activeFlow ? 1.5 : 1}
                  strokeDasharray={dashed ? "3 3" : undefined}
                />
                {activeFlow ? (
                  <path
                    d={item.path}
                    fill="none"
                    pathLength={100}
                    stroke="var(--color-term-ink)"
                    strokeWidth={1.5}
                    strokeLinecap="round"
                    strokeDasharray="12 88"
                    className="motion-safe:animate-flywheel-wire-flow"
                  />
                ) : null}
              </g>
            );
          })}
        </svg>

        {props.layout.addSubsectionAnchor && props.onAddSubsection ? (
          <button
            type="button"
            data-terminal-control=""
            onClick={props.onAddSubsection}
            style={{
              left: `${props.layout.addSubsectionAnchor.x}px`,
              top: `${props.layout.addSubsectionAnchor.y}px`,
            }}
            className="absolute z-20 border border-term-border bg-term-bg px-2 py-0.5 font-mono text-2xs text-term-muted transition-colors hover:border-term-ink hover:text-term-ink"
          >
            <T>+ subsection</T>
          </button>
        ) : null}

        {props.layout.nodes.map((item) => (
          <OperatorTile
            key={item.node.id}
            item={item}
            entries={props.entries}
            selected={props.selectedNodeId === item.node.id}
            onSelect={props.onSelectNode}
            onDiveIn={props.onDiveInNode}
            onAttachProvider={props.onAttachProvider}
          />
        ))}
      </div>

      {/* Whisper-quiet bottom-left scale control */}
      <div
        data-terminal-control=""
        className="absolute bottom-3 left-3 z-20 flex items-center gap-2 font-mono text-3xs text-term-muted"
      >
        <button
          type="button"
          onClick={() => handleZoomStep(-0.15)}
          disabled={transform.scale <= MIN_ZOOM}
          aria-label={gt`Zoom out`}
          className="hover:text-term-ink disabled:opacity-30"
        >
          {"-"}
        </button>
        <span className="tabular-nums">{Math.round(transform.scale * 100)}%</span>
        <button
          type="button"
          onClick={() => handleZoomStep(0.15)}
          disabled={transform.scale >= MAX_ZOOM}
          aria-label={gt`Zoom in`}
          className="hover:text-term-ink disabled:opacity-30"
        >
          {"+"}
        </button>
        <button
          type="button"
          onClick={handleFit}
          aria-label={gt`Fit map to view`}
          className="hover:text-term-ink"
        >
          <T>fit</T>
        </button>
      </div>
    </div>
  );
}
