import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type NodeId,
  type ProviderDriverKind,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  CommandOutputPanel,
  useCommandOutputStreaming,
} from "~/components/chat/CommandOutputPanel";
import { toastManager } from "~/components/ui/toast";
import { cn, newMessageId } from "~/lib/utils";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "~/providerInstances";
import { useThreadProjection, useThreadVisibleTurnItems } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { useTurnItemDetail } from "~/state/queries";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { describeSelection } from "../flywheelSend";
import { subagentNodeId, threadNodeId, type TerminalMapNode } from "./flywheelTerminalGraph";
import type { TerminalWorkflowSubsection } from "./flywheelTerminalWorkflow";
import {
  buildNativeSubagentBlocks,
  buildTerminalStreamBlocks,
  terminalStreamTailSignature,
  type TerminalStreamBlock,
} from "./flywheelTerminalStream";

interface CliGlyphs {
  readonly prompt: string;
  readonly think: string;
  readonly bullet: string;
  readonly branch: string;
  readonly output: string;
  readonly bash: string;
}

function cliGlyphsForDriver(driver: ProviderDriverKind | undefined): CliGlyphs {
  if (driver === "claudeAgent") {
    return { prompt: "❯", think: "✽", bullet: "●", branch: "⎿", output: "⏺", bash: "Bash" };
  }
  if (driver === "codex") {
    return { prompt: "›", think: "•", bullet: "•", branch: "│", output: "•", bash: "Ran" };
  }
  return { prompt: ">", think: "✦", bullet: "●", branch: "│", output: "▸", bash: "$" };
}

function numberedDiffLines(
  diff: string,
): ReadonlyArray<{ readonly key: string; readonly text: string }> {
  const result: Array<{ readonly key: string; readonly text: string }> = [];
  let offset = 0;
  for (const text of diff.split("\n")) {
    result.push({ key: `${offset}:${text.length}`, text });
    offset += text.length + 1;
  }
  return result;
}

function ThinkingRow(props: {
  readonly block: Extract<TerminalStreamBlock, { readonly kind: "thinking" }>;
  readonly environmentId: EnvironmentId;
  readonly glyphs: CliGlyphs;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(!(props.block.omitted && !props.block.streaming));
  const detailQuery = useTurnItemDetail(
    open &&
      props.block.omitted &&
      props.block.sourceThreadId !== null &&
      props.block.sourceItemId !== null
      ? {
          environmentId: props.environmentId,
          threadId: props.block.sourceThreadId,
          itemId: props.block.sourceItemId,
          revision: props.block.revision,
        }
      : null,
  );
  const detailItem = detailQuery.data?.item ?? null;
  const text = (detailItem?.type === "reasoning" ? detailItem.text : null) ?? props.block.text;

  return (
    <div className="space-y-0.5">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 text-left text-2xs text-term-dim italic hover:text-term-muted"
      >
        <span>{props.glyphs.think}</span>
        <span>{props.block.streaming ? gt`thinking…` : gt`thinking`}</span>
      </button>
      {open && text ? (
        <div className="pl-3.5 text-xs leading-relaxed whitespace-pre-wrap break-words text-term-muted italic">
          {text}
        </div>
      ) : null}
    </div>
  );
}

function CommandRow(props: {
  readonly block: Extract<TerminalStreamBlock, { readonly kind: "command" }>;
  readonly environmentId: EnvironmentId;
  readonly glyphs: CliGlyphs;
  readonly streamingSupported: boolean;
}) {
  const [open, setOpen] = useState(props.block.failed || props.block.status === "running");
  const useLivePanel = open && props.streamingSupported;
  const detailQuery = useTurnItemDetail(
    open && !useLivePanel && props.block.omitted
      ? {
          environmentId: props.environmentId,
          threadId: props.block.sourceThreadId,
          itemId: props.block.sourceItemId,
          revision: props.block.revision,
        }
      : null,
  );
  const detailItem = detailQuery.data?.item ?? null;
  const output =
    (detailItem?.type === "command_execution" ? (detailItem.output ?? null) : null) ??
    props.block.output;

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full min-w-0 items-baseline gap-1.5 text-left text-xs hover:text-term-ink"
      >
        <span className={props.block.failed ? "text-term-rose" : "text-term-dim"} aria-hidden>
          {props.glyphs.bullet}
        </span>
        <span className="shrink-0 font-semibold text-term-ink">{props.glyphs.bash}</span>
        <span className="min-w-0 flex-1 truncate text-term-muted">
          {props.glyphs.bash === "Bash" ? `(${props.block.command})` : props.block.command}
        </span>
        {props.block.exitCode !== null && props.block.exitCode !== 0 ? (
          <span className="shrink-0 text-3xs text-term-rose tabular-nums">
            {`exit ${props.block.exitCode}`}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="mt-0.5 flex items-start gap-2 pl-3.5 text-2xs text-term-muted">
          <span className="shrink-0 text-term-dim" aria-hidden>
            {props.glyphs.branch}
          </span>
          <div className="min-w-0 flex-1">
            {useLivePanel ? (
              <CommandOutputPanel
                environmentId={props.environmentId}
                threadId={props.block.sourceThreadId}
                itemId={props.block.sourceItemId}
                resizable="compact"
              />
            ) : output ? (
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all">{output}</pre>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function FileChangeRow(props: {
  readonly block: Extract<TerminalStreamBlock, { readonly kind: "file_change" }>;
  readonly environmentId: EnvironmentId;
  readonly glyphs: CliGlyphs;
}) {
  const [open, setOpen] = useState(false);
  const detailQuery = useTurnItemDetail(
    open && props.block.diffStr === null
      ? {
          environmentId: props.environmentId,
          threadId: props.block.sourceThreadId,
          itemId: props.block.sourceItemId,
          revision: props.block.revision,
        }
      : null,
  );
  const detailItem = detailQuery.data?.item ?? null;
  const fetchedDiff =
    detailItem?.type === "file_change"
      ? (detailItem.diffStr ??
        (detailItem.oldStr !== undefined || detailItem.newStr !== undefined
          ? [
              ...(detailItem.oldStr ? detailItem.oldStr.split("\n").map((l) => `- ${l}`) : []),
              ...(detailItem.newStr ? detailItem.newStr.split("\n").map((l) => `+ ${l}`) : []),
            ].join("\n")
          : null))
      : null;
  const diff = props.block.diffStr ?? fetchedDiff;

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full min-w-0 items-baseline gap-1.5 text-left text-xs hover:text-term-ink"
      >
        <span className="text-term-dim" aria-hidden>
          {props.glyphs.bullet}
        </span>
        <span className="shrink-0 font-semibold text-term-ink">{props.block.operation}</span>
        <span className="min-w-0 flex-1 truncate text-term-muted">{props.block.fileName}</span>
        {props.block.additions !== null ? (
          <span className="shrink-0 text-3xs text-term-muted tabular-nums">
            +{props.block.additions}
          </span>
        ) : null}
        {props.block.deletions !== null ? (
          <span className="shrink-0 text-3xs text-term-dim tabular-nums">
            -{props.block.deletions}
          </span>
        ) : null}
      </button>
      {open && diff ? (
        <div className="mt-0.5 flex items-start gap-2 pl-3.5 text-2xs">
          <span className="shrink-0 text-term-dim" aria-hidden>
            {props.glyphs.branch}
          </span>
          <pre className="max-h-60 min-w-0 flex-1 overflow-auto whitespace-pre-wrap break-all leading-snug">
            {numberedDiffLines(diff).map((line) => (
              <div
                key={`${props.block.id}:${line.key}`}
                className={
                  line.text.startsWith("+") && !line.text.startsWith("+++")
                    ? "text-term-ink"
                    : line.text.startsWith("-") && !line.text.startsWith("---")
                      ? "text-term-dim line-through"
                      : "text-term-muted"
                }
              >
                {line.text}
              </div>
            ))}
          </pre>
        </div>
      ) : null}
    </div>
  );
}

function ToolRow(props: {
  readonly block: Extract<TerminalStreamBlock, { readonly kind: "tool" }>;
  readonly environmentId: EnvironmentId;
  readonly glyphs: CliGlyphs;
}) {
  const [open, setOpen] = useState(false);
  const detailQuery = useTurnItemDetail(
    open &&
      props.block.omitted &&
      props.block.sourceThreadId !== null &&
      props.block.sourceItemId !== null
      ? {
          environmentId: props.environmentId,
          threadId: props.block.sourceThreadId,
          itemId: props.block.sourceItemId,
          revision: props.block.revision,
        }
      : null,
  );
  const detailItem = detailQuery.data?.item ?? null;
  const fetchedDetail =
    detailItem?.type === "dynamic_tool" && detailItem.output !== undefined
      ? typeof detailItem.output === "string"
        ? detailItem.output
        : JSON.stringify(detailItem.output, null, 2)
      : null;
  const detail = fetchedDetail ?? props.block.detail;

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full min-w-0 items-baseline gap-1.5 text-left text-xs hover:text-term-ink"
      >
        <span className="text-term-dim" aria-hidden>
          {props.glyphs.bullet}
        </span>
        <span className="shrink-0 font-semibold text-term-ink">{props.block.toolName}</span>
        {props.block.summary ? (
          <span className="min-w-0 flex-1 truncate text-term-muted">{props.block.summary}</span>
        ) : null}
      </button>
      {open && detail ? (
        <div className="mt-0.5 flex items-start gap-2 pl-3.5 text-2xs text-term-muted">
          <span className="shrink-0 text-term-dim" aria-hidden>
            {props.glyphs.branch}
          </span>
          <pre className="max-h-48 min-w-0 flex-1 overflow-auto whitespace-pre-wrap break-words">
            {detail}
          </pre>
        </div>
      ) : null}
    </div>
  );
}

export function FlywheelTerminalInspector(props: {
  readonly node: TerminalMapNode;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly maximized: boolean;
  readonly onToggleMaximize: () => void;
  readonly onClose: () => void;
  readonly onSelectNodeId: (nodeId: string) => void;
  readonly onOpenInChat: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onAttachChild: (node: TerminalMapNode) => void;
  readonly subsections?: ReadonlyArray<TerminalWorkflowSubsection> | undefined;
  readonly currentSubsectionId?: string | null | undefined;
  readonly onChangeSubsection?: ((subsectionId: string) => void) | undefined;
}) {
  const gt = useGT();
  const threadRef =
    props.node.threadId !== null
      ? scopeThreadRef(props.node.environmentId, props.node.threadId)
      : null;
  const projection = useThreadProjection(threadRef)?.projection ?? null;
  const turnItems = useThreadVisibleTurnItems(threadRef);
  const streamingSupported = useCommandOutputStreaming(props.node.environmentId);
  const providers = (useEnvironmentProviders().get(props.node.environmentId) ??
    []) as ServerProvider[];
  const providerEntries =
    props.entries.length > 0 ? props.entries : deriveProviderInstanceEntries(providers);

  const canOperate = useEnvironmentScope(props.node.environmentId, AuthOrchestrationOperateScope);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });

  const [followTail, setFollowTail] = useState(true);
  const [promptDraft, setPromptDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const blocks =
    props.node.threadId !== null
      ? buildTerminalStreamBlocks(turnItems)
      : buildNativeSubagentBlocks(props.node);

  const tailSignature = terminalStreamTailSignature(blocks);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps CLI stream pinned to the tail while following
  useEffect(() => {
    if (!followTail || !tailSignature) return;
    const viewport = scrollRef.current;
    if (!viewport) return;
    viewport.scrollTop = viewport.scrollHeight;
  }, [followTail, tailSignature]);

  const modelEntry = props.node.modelSelection
    ? providerEntries.find(
        (candidate) => candidate.instanceId === props.node.modelSelection?.instanceId,
      )
    : undefined;
  const described = props.node.modelSelection
    ? describeSelection(providerEntries, props.node.modelSelection)
    : null;
  const glyphs = cliGlyphsForDriver(modelEntry?.driverKind);

  const handleSendFollowUp = async (event: FormEvent) => {
    event.preventDefault();
    const text = promptDraft.trim();
    if (!text || props.node.threadId === null || !props.node.canMessage || sending || !canOperate) {
      return;
    }
    setSending(true);
    const runtimeMode = projection?.thread.runtimeMode ?? "auto";
    const interactionMode = projection?.thread.interactionMode ?? "default";
    const result = await startTurn({
      environmentId: props.node.environmentId,
      input: {
        threadId: props.node.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          attachments: [],
        },
        ...(props.node.modelSelection ? { modelSelection: props.node.modelSelection } : {}),
        runtimeMode,
        interactionMode,
        dispatchMode: "auto",
      },
    });
    setSending(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not send message` });
      return;
    }
    setPromptDraft("");
    setFollowTail(true);
  };

  const canStop =
    (props.node.status === "running" || props.node.status === "waiting") &&
    props.node.stopTarget !== null &&
    canOperate;

  const handleStop = async () => {
    if (stopping || !canOperate || props.node.stopTarget === null) return;
    setStopping(true);
    const result = await interruptTurn({
      environmentId: props.node.environmentId,
      input: props.node.stopTarget.input,
    });
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not stop agent` });
    }
    setStopping(false);
  };

  const handleSubagentJump = (subagentId: NodeId, childThreadId: ThreadId | null) => {
    const nextId =
      childThreadId !== null
        ? threadNodeId(props.node.environmentId, childThreadId)
        : subagentNodeId(props.node.environmentId, subagentId);
    props.onSelectNodeId(nextId);
  };

  return (
    <aside
      aria-label={gt`Agent terminal`}
      className={cn(
        "flex min-h-0 flex-col border-l border-term-border bg-term-bg font-mono text-term-ink",
        props.maximized ? "w-full flex-1" : "w-full shrink-0 sm:w-96 xl:w-lg",
      )}
    >
      {/* Keep inspector controls clear of Windows/Linux Electron titlebar overlay (minimize/maximize/close) */}
      <div
        aria-hidden
        className="drag-region hidden h-(--workspace-topbar-height) shrink-0 wco:block"
      />

      {/* Single quiet top line */}
      <div
        className={cn(
          "flex shrink-0 items-center justify-between gap-2 border-b border-term-border px-4 py-2 text-2xs text-term-dim",
          props.maximized && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        )}
      >
        <div className="flex min-w-0 items-center gap-2 truncate">
          <span className="truncate font-semibold text-term-ink">
            {props.node.role.toLowerCase()}
          </span>
          {described ? <span className="truncate">{described.modelLabel}</span> : null}
          {props.node.kind === "subagent" &&
          props.node.depth === 1 &&
          props.subsections &&
          props.subsections.length > 0 &&
          props.onChangeSubsection ? (
            <select
              aria-label={gt`Move to subsection`}
              value={props.currentSubsectionId ?? ""}
              onChange={(event) => {
                if (event.currentTarget.value) {
                  props.onChangeSubsection?.(event.currentTarget.value);
                }
              }}
              className="max-w-28 truncate bg-term-bg text-3xs text-term-dim hover:text-term-ink focus:outline-none"
            >
              {props.subsections.map((sub) => (
                <option key={sub.id} value={sub.id}>
                  {sub.name}
                </option>
              ))}
            </select>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {canStop ? (
            <button
              type="button"
              disabled={stopping}
              onClick={() => void handleStop()}
              className="text-term-rose hover:underline"
            >
              <T>stop</T>
            </button>
          ) : null}
          {props.node.canDelegate && canOperate ? (
            <button
              type="button"
              onClick={() => props.onAttachChild(props.node)}
              aria-label={gt`Attach provider`}
              className="hover:text-term-ink"
            >
              {"+"}
            </button>
          ) : null}
          {props.node.threadId !== null ? (
            <button
              type="button"
              onClick={() => props.onOpenInChat(props.node.environmentId, props.node.threadId!)}
              aria-label={gt`Open in chat`}
              className="hover:text-term-ink"
            >
              {"↗"}
            </button>
          ) : null}
          <button
            type="button"
            onClick={props.onToggleMaximize}
            aria-label={props.maximized ? gt`Exit full view` : gt`Full view`}
            className="hover:text-term-ink"
          >
            {props.maximized ? "↙" : "⤢"}
          </button>
          <button
            type="button"
            onClick={props.onClose}
            aria-label={gt`Close`}
            className="hover:text-term-ink"
          >
            {"×"}
          </button>
        </div>
      </div>

      {/* Pure pitch-black raw CLI text stream */}
      <div
        ref={scrollRef}
        onScroll={() => {
          const el = scrollRef.current;
          if (!el) return;
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          if (atBottom !== followTail) setFollowTail(atBottom);
        }}
        className="relative min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 text-xs leading-relaxed"
      >
        {blocks.length === 0 ? (
          <div className="text-term-dim italic">
            {props.node.status === "running" ? `${glyphs.think} thinking…` : <T>empty</T>}
          </div>
        ) : (
          blocks.map((block) => {
            switch (block.kind) {
              case "prompt":
                return (
                  <div key={block.id} className="flex items-start gap-2 text-term-ink">
                    <span className="shrink-0 text-term-dim" aria-hidden>
                      {glyphs.prompt}
                    </span>
                    <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                      {block.text}
                    </div>
                  </div>
                );
              case "thinking":
                return (
                  <ThinkingRow
                    key={block.id}
                    block={block}
                    environmentId={props.node.environmentId}
                    glyphs={glyphs}
                  />
                );
              case "command":
                return (
                  <CommandRow
                    key={block.id}
                    block={block}
                    environmentId={props.node.environmentId}
                    glyphs={glyphs}
                    streamingSupported={streamingSupported}
                  />
                );
              case "file_change":
                return (
                  <FileChangeRow
                    key={block.id}
                    block={block}
                    environmentId={props.node.environmentId}
                    glyphs={glyphs}
                  />
                );
              case "tool":
                return (
                  <ToolRow
                    key={block.id}
                    block={block}
                    environmentId={props.node.environmentId}
                    glyphs={glyphs}
                  />
                );
              case "subagent":
                return (
                  <div key={block.id} className="flex items-baseline gap-1.5 text-xs">
                    <span className="text-term-dim" aria-hidden>
                      {glyphs.bullet}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleSubagentJump(block.subagentId, block.childThreadId)}
                      className="min-w-0 flex-1 truncate text-left text-term-ink hover:underline"
                    >
                      {block.title}
                    </button>
                    <span className="shrink-0 text-3xs text-term-dim">{"→"}</span>
                  </div>
                );
              case "output":
                return (
                  <div key={block.id} className="flex items-start gap-2 text-term-ink">
                    <span className="shrink-0 text-term-dim" aria-hidden>
                      {glyphs.output}
                    </span>
                    <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                      {block.text}
                      {block.streaming ? (
                        <span
                          aria-hidden
                          className="ml-0.5 inline-block h-3.5 w-1.5 bg-term-ink align-middle"
                        />
                      ) : null}
                    </div>
                  </div>
                );
              case "todo":
                return (
                  <div key={block.id} className="space-y-0.5 pl-3.5 text-2xs text-term-muted">
                    {block.steps.map((step) => (
                      <div key={`${block.id}:${step.id}`} className="flex items-start gap-1.5">
                        <span className="text-term-dim">
                          {step.status === "completed" ? "×" : "·"}
                        </span>
                        <span
                          className={
                            step.status === "completed" ? "text-term-dim line-through" : ""
                          }
                        >
                          {step.step}
                        </span>
                      </div>
                    ))}
                  </div>
                );
              case "alert":
                return (
                  <div
                    key={block.id}
                    className={cn(
                      "text-xs",
                      block.tone === "error" ? "text-term-rose" : "text-term-muted",
                    )}
                  >
                    {block.text}
                  </div>
                );
            }
          })
        )}
      </div>

      {/* Single raw prompt line */}
      {props.node.canMessage ? (
        <form
          onSubmit={(event) => void handleSendFollowUp(event)}
          className="flex shrink-0 items-center gap-2 border-t border-term-border bg-term-bg px-4 py-2.5"
        >
          <span className="shrink-0 text-term-dim" aria-hidden>
            {glyphs.prompt}
          </span>
          <input
            type="text"
            value={promptDraft}
            disabled={!canOperate || sending}
            onChange={(event) => setPromptDraft(event.currentTarget.value)}
            placeholder={canOperate ? "" : gt`read-only`}
            aria-label={gt`Message agent`}
            className="min-w-0 flex-1 bg-transparent text-xs text-term-ink placeholder:text-term-dim focus:outline-none"
          />
        </form>
      ) : null}
    </aside>
  );
}
