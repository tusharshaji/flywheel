import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import type {
  NodeId,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItemStatus,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import type { TerminalMapNode } from "./flywheelTerminalGraph";

export type TerminalStreamBlock =
  | {
      readonly kind: "prompt";
      readonly id: string;
      readonly text: string;
      readonly status: OrchestrationV2TurnItemStatus;
      readonly timestampMs: number;
    }
  | {
      readonly kind: "thinking";
      readonly id: string;
      readonly sourceThreadId: ThreadId | null;
      readonly sourceItemId: TurnItemId | null;
      readonly text: string;
      readonly streaming: boolean;
      readonly omitted: boolean;
      readonly revision: string;
      readonly status: OrchestrationV2TurnItemStatus;
      readonly timestampMs: number;
    }
  | {
      readonly kind: "command";
      readonly id: string;
      readonly sourceThreadId: ThreadId;
      readonly sourceItemId: TurnItemId;
      readonly command: string;
      readonly description: string | null;
      readonly output: string | null;
      readonly exitCode: number | null;
      readonly failed: boolean;
      readonly omitted: boolean;
      readonly revision: string;
      readonly status: OrchestrationV2TurnItemStatus;
      readonly timestampMs: number;
    }
  | {
      readonly kind: "file_change";
      readonly id: string;
      readonly sourceThreadId: ThreadId;
      readonly sourceItemId: TurnItemId;
      readonly fileName: string;
      readonly operation: string;
      readonly additions: number | null;
      readonly deletions: number | null;
      readonly diffStr: string | null;
      readonly revision: string;
      readonly status: OrchestrationV2TurnItemStatus;
      readonly timestampMs: number;
    }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly sourceThreadId: ThreadId | null;
      readonly sourceItemId: TurnItemId | null;
      readonly toolName: string;
      readonly summary: string;
      readonly detail: string | null;
      readonly omitted: boolean;
      readonly revision: string;
      readonly status: OrchestrationV2TurnItemStatus;
      readonly timestampMs: number;
    }
  | {
      readonly kind: "subagent";
      readonly id: string;
      readonly subagentId: NodeId;
      readonly childThreadId: ThreadId | null;
      readonly providerInstanceId: ProviderInstanceId;
      readonly title: string;
      readonly prompt: string;
      readonly progress: string | null;
      readonly result: string | null;
      readonly status: OrchestrationV2TurnItemStatus;
      readonly timestampMs: number;
    }
  | {
      readonly kind: "output";
      readonly id: string;
      readonly text: string;
      readonly streaming: boolean;
      readonly status: OrchestrationV2TurnItemStatus;
      readonly timestampMs: number;
    }
  | {
      readonly kind: "todo";
      readonly id: string;
      readonly explanation: string | null;
      readonly steps: ReadonlyArray<{
        readonly id: string;
        readonly step: string;
        readonly status: string;
      }>;
      readonly status: OrchestrationV2TurnItemStatus;
      readonly timestampMs: number;
    }
  | {
      readonly kind: "alert";
      readonly id: string;
      readonly tone: "warning" | "error" | "info";
      readonly label: string;
      readonly text: string;
      readonly status: OrchestrationV2TurnItemStatus;
      readonly timestampMs: number;
    };

function cleanSnippet(raw: string, maxChars = 110): string {
  const line = raw
    .replace(/\r/g, "")
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  if (!line) return "";
  return line.length <= maxChars ? line : `${line.slice(0, maxChars - 1)}…`;
}

function stringifyUnknown(value: unknown, maxChars = 600): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars)}…`;
  }
  try {
    const json = JSON.stringify(value, null, 2);
    if (!json || json === "{}" || json === "[]") return null;
    return json.length <= maxChars ? json : `${json.slice(0, maxChars)}…`;
  } catch {
    return null;
  }
}

function formatToolInputSummary(input: unknown): string {
  if (typeof input === "string") return cleanSnippet(input, 90);
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const record = input as Record<string, unknown>;
    const preferred =
      record.path ??
      record.file_path ??
      record.filePath ??
      record.query ??
      record.pattern ??
      record.command ??
      record.title ??
      record.url ??
      record.task;
    if (typeof preferred === "string" && preferred.trim()) return cleanSnippet(preferred, 90);
    const keys = Object.keys(record).slice(0, 3);
    if (keys.length > 0) return keys.join(", ");
  }
  return "";
}

/** Converts live thread turn items into CLI terminal stream blocks, preserving inherited source identity. */
export function buildTerminalStreamBlocks(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ReadonlyArray<TerminalStreamBlock> {
  const blocks: TerminalStreamBlock[] = [];
  for (const entry of items) {
    const { item, sourceThreadId, sourceItemId } = entry;
    const timestampMs = DateTime.toEpochMillis(item.startedAt ?? item.updatedAt);
    const revision = turnItemDetailRevision(item);

    switch (item.type) {
      case "user_message": {
        if (!item.text.trim()) break;
        blocks.push({
          kind: "prompt",
          id: item.id,
          text: item.text,
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "reasoning": {
        if (!item.text.trim() && !item.streaming && !item.textOmitted) break;
        blocks.push({
          kind: "thinking",
          id: item.id,
          sourceThreadId,
          sourceItemId,
          text: item.text,
          streaming: item.streaming,
          omitted: item.textOmitted !== undefined,
          revision,
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "command_execution": {
        blocks.push({
          kind: "command",
          id: item.id,
          sourceThreadId,
          sourceItemId,
          command: item.input,
          description: item.description ?? null,
          output: item.output ?? null,
          exitCode: item.exitCode ?? null,
          failed:
            item.status === "failed" ||
            item.outputIndicatesFailure === true ||
            (item.exitCode !== undefined && item.exitCode !== 0),
          omitted: item.outputOmitted === true,
          revision,
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "file_change": {
        blocks.push({
          kind: "file_change",
          id: item.id,
          sourceThreadId,
          sourceItemId,
          fileName: item.fileName,
          operation: item.operation ?? "edit",
          additions: item.additions ?? null,
          deletions: item.deletions ?? null,
          diffStr: item.diffStr ?? null,
          revision,
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "file_search": {
        const count = item.results?.length ?? 0;
        blocks.push({
          kind: "tool",
          id: item.id,
          sourceThreadId,
          sourceItemId,
          toolName: "Search",
          summary: item.pattern ? `"${item.pattern}"` : (item.title ?? "workspace"),
          detail: count > 0 ? `${count} match${count === 1 ? "" : "es"}` : null,
          omitted: false,
          revision,
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "web_search": {
        const count = item.results?.length ?? 0;
        blocks.push({
          kind: "tool",
          id: item.id,
          sourceThreadId,
          sourceItemId,
          toolName: "WebSearch",
          summary: item.patterns?.join(", ") || item.title || "web",
          detail: count > 0 ? `${count} result${count === 1 ? "" : "s"}` : null,
          omitted: false,
          revision,
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "dynamic_tool": {
        const toolName = item.toolName ?? item.title ?? "Tool";
        blocks.push({
          kind: "tool",
          id: item.id,
          sourceThreadId,
          sourceItemId,
          toolName,
          summary: formatToolInputSummary(item.input),
          detail: stringifyUnknown(item.output),
          omitted: item.outputOmitted === true,
          revision,
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "subagent": {
        blocks.push({
          kind: "subagent",
          id: item.id,
          subagentId: item.subagentId,
          childThreadId: item.childThreadId,
          providerInstanceId: item.providerInstanceId,
          title: item.title ?? cleanSnippet(item.prompt, 72) ?? "Subagent",
          prompt: item.prompt,
          progress: item.progress ?? null,
          result: item.result,
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "assistant_message": {
        if (!item.text.trim() && !item.streaming) break;
        blocks.push({
          kind: "output",
          id: item.id,
          text: item.text,
          streaming: item.streaming,
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "todo_list": {
        blocks.push({
          kind: "todo",
          id: item.id,
          explanation: item.explanation ?? null,
          steps: item.steps.map((step) => ({
            id: step.id,
            step: step.text,
            status: step.status,
          })),
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "approval_request": {
        blocks.push({
          kind: "alert",
          id: item.id,
          tone: "warning",
          label: "APPROVAL",
          text: item.prompt ?? item.reason ?? `Waiting for ${item.requestKind} approval`,
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "user_input_request": {
        const firstQuestion = item.questions[0]?.question ?? "Waiting for user response";
        blocks.push({
          kind: "alert",
          id: item.id,
          tone: "warning",
          label: "INPUT",
          text: firstQuestion,
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "error": {
        blocks.push({
          kind: "alert",
          id: item.id,
          tone: "error",
          label: item.failure.code ?? "ERROR",
          text: item.failure.message,
          status: item.status,
          timestampMs,
        });
        break;
      }
      case "system_notice": {
        blocks.push({
          kind: "alert",
          id: item.id,
          tone: item.level === "error" ? "error" : item.level === "warning" ? "warning" : "info",
          label: "NOTICE",
          text: item.message,
          status: item.status,
          timestampMs,
        });
        break;
      }
      default:
        break;
    }
  }
  return blocks;
}

/** Synthesizes terminal blocks for threadless subagents (native or remote). */
export function buildNativeSubagentBlocks(
  node: TerminalMapNode,
): ReadonlyArray<TerminalStreamBlock> {
  const blocks: TerminalStreamBlock[] = [];
  const baseTs = node.startedAtMs ?? node.updatedAtMs;
  const itemStatus: OrchestrationV2TurnItemStatus =
    node.status === "running"
      ? "running"
      : node.status === "failed"
        ? "failed"
        : node.status === "completed"
          ? "completed"
          : node.status === "waiting"
            ? "waiting"
            : "pending";
  if (node.prompt) {
    blocks.push({
      kind: "prompt",
      id: `${node.id}:prompt`,
      text: node.prompt,
      status: "completed",
      timestampMs: baseTs,
    });
  }
  if (node.progress) {
    blocks.push({
      kind: "thinking",
      id: `${node.id}:progress`,
      sourceThreadId: null,
      sourceItemId: null,
      text: node.progress,
      streaming: node.status === "running",
      omitted: false,
      revision: String(node.updatedAtMs),
      status: itemStatus,
      timestampMs: node.updatedAtMs,
    });
  }
  if (node.result) {
    blocks.push({
      kind: "output",
      id: `${node.id}:result`,
      text: node.result,
      streaming: false,
      status: itemStatus,
      timestampMs: node.completedAtMs ?? node.updatedAtMs,
    });
  }
  return blocks;
}

/** Computes a streaming-sensitive signature so live-tail scrolling tracks growing text. */
export function terminalStreamTailSignature(blocks: ReadonlyArray<TerminalStreamBlock>): string {
  const last = blocks.at(-1);
  if (!last) return "0";
  let lastLen = 0;
  if (last.kind === "thinking" || last.kind === "output" || last.kind === "prompt") {
    lastLen = last.text.length;
  } else if (last.kind === "command") {
    lastLen = (last.output?.length ?? 0) + last.command.length;
  }
  return `${blocks.length}:${last.id}:${lastLen}`;
}

/** Extracts 5 concise monospace lines of live flowing text for a TouchDesigner-style DAT node viewport. */
export function extractNodeViewportLines(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem> | null,
  fallbackText: string | null,
  maxLines = 5,
): ReadonlyArray<string> {
  const collected: string[] = [];
  if (items && items.length > 0) {
    for (let i = items.length - 1; i >= 0 && collected.length < maxLines; i -= 1) {
      const { item } = items[i]!;
      switch (item.type) {
        case "reasoning": {
          const lines = item.text
            .replace(/\r/g, "")
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean);
          for (let j = lines.length - 1; j >= 0 && collected.length < maxLines; j -= 1) {
            collected.unshift(lines[j]!);
          }
          break;
        }
        case "command_execution":
          collected.unshift(`$ ${cleanSnippet(item.input, 60)}`);
          break;
        case "file_change":
          collected.unshift(`${item.operation ?? "edit"} ${item.fileName}`);
          break;
        case "file_search":
          collected.unshift(`search ${item.pattern ?? ""}`.trim());
          break;
        case "dynamic_tool":
          collected.unshift(`${item.toolName ?? "tool"}(${formatToolInputSummary(item.input)})`);
          break;
        case "assistant_message": {
          const lines = item.text
            .replace(/\r/g, "")
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean);
          for (let j = lines.length - 1; j >= 0 && collected.length < maxLines; j -= 1) {
            collected.unshift(lines[j]!);
          }
          break;
        }
        case "error":
          collected.unshift(`err: ${cleanSnippet(item.failure.message, 60)}`);
          break;
        default:
          break;
      }
    }
  }
  if (collected.length > 0) return collected.slice(-maxLines);
  if (fallbackText?.trim()) {
    return fallbackText
      .replace(/\r/g, "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, maxLines);
  }
  return [];
}
