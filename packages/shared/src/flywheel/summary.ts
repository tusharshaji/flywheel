import type {
  FlywheelSummary,
  ModelSelection,
  OrchestrationV2ThreadProjection,
  ServerProvider,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { readQuota } from "./flywheelQuota.ts";
import type { FlywheelRun } from "./run.ts";
import { collectChecks } from "./flywheelChecks.ts";

type Balance = FlywheelSummary["quota"][string]["session"];
export function sampleBalance(
  before: Balance | undefined,
  remaining: number | null,
  resetAt: number | null = null,
): Balance {
  if (remaining === null && before) return before;
  const reset =
    before?.resetAt != null &&
    resetAt !== null &&
    resetAt !== before.resetAt &&
    remaining !== null &&
    before.end !== null &&
    remaining > before.end;
  const delta =
    remaining === null || before?.end == null
      ? 0
      : Math.max(0, (reset ? 100 : before.end) - remaining);
  return {
    start: before?.start ?? remaining,
    end: remaining,
    spent: (before?.spent ?? 0) + delta,
    resetAt,
  };
}
export function sampleUsage(
  run: FlywheelRun,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  projection?: Pick<OrchestrationV2ThreadProjection, "messages" | "runs" | "subagents" | "thread">,
): FlywheelSummary {
  const before = run.summary;
  const anchor = projection?.messages.findIndex((m) => m.id === run.startMessageId) ?? -1;
  const ids = new Set(
    projection?.messages
      .slice(Math.max(0, anchor))
      .filter(
        (m) =>
          m.id === run.startMessageId ||
          m.id.startsWith(`flywheel:${run.threadId}:${run.startedAt}:`),
      )
      .map((m) => m.id),
  );
  const turns = projection?.runs.filter((r) => ids.has(r.userMessageId)) ?? [];
  const runIds = new Set(turns.map((r) => r.id));
  const children =
    projection?.subagents.filter((c) => c.runId !== null && runIds.has(c.runId)) ?? [];
  const selections: ModelSelection[] = [
    run.originalLead,
    run.lead,
    ...turns.map((t) => t.modelSelection),
    ...children.flatMap((c) =>
      c.modelSelection
        ? [c.modelSelection]
        : c.model
          ? [{ instanceId: c.providerInstanceId, model: c.model }]
          : [],
    ),
  ];
  const used = new Map(selections.map((s) => [s.instanceId, s]));
  const quota = { ...before?.quota };
  for (const selection of used.values()) {
    const read = readQuota(selection, providers, sources);
    const last = quota[selection.instanceId];
    quota[selection.instanceId] = {
      session: sampleBalance(last?.session, read.session, read.sessionResetsAt),
      weekly: sampleBalance(last?.weekly, read.weekly, read.weeklyResetsAt),
    };
  }
  return {
    completed: projection
      ? turns.filter((r) => r.status === "completed").length
      : (before?.completed ?? 0),
    subagents: projection ? children.length : (before?.subagents ?? 0),
    models: [
      ...new Set([
        ...(before?.models ?? []),
        ...selections.map((s) => s.instanceId + " · " + s.model),
      ]),
    ],
    quota,
    checksPassed: before?.checksPassed ?? 0,
    checksFailed: before?.checksFailed ?? 0,
    pullRequests:
      projection?.thread.pullRequests
        ?.filter(
          (pr) => pr.source !== "stack-dismissed" && Date.parse(pr.linkedAt) >= run.startedAt,
        )
        .map((pr) => pr.url) ??
      before?.pullRequests ??
      [],
  };
}

export function countChecks(
  summary: FlywheelSummary,
  observed: ReturnType<typeof collectChecks>,
  gate?: { passed: boolean },
): FlywheelSummary {
  return {
    ...summary,
    checksPassed:
      summary.checksPassed +
      observed.filter((c) => c.result === "passed").length +
      Number(gate?.passed === true),
    checksFailed:
      summary.checksFailed +
      observed.filter((c) => c.result === "failed").length +
      Number(gate?.passed === false),
  };
}
