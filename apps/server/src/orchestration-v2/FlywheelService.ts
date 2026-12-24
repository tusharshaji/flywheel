import {
  CheckpointId,
  CommandId,
  WS_METHODS,
  FlywheelError,
  FlywheelPreferences,
  FlywheelSession,
  type FlywheelMutation,
  type FlywheelPreferencesSetInput,
  type ModelSelection,
  type ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Semaphore from "effect/Semaphore";
import { ServerConfig } from "../config.ts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import {
  advanceFlywheel,
  quotaRecovered,
  rollbackIteration,
} from "@t3tools/shared/flywheel/flywheelEngine";
import { applyAction } from "@t3tools/shared/flywheel/actions";
import { sampleUsage } from "@t3tools/shared/flywheel/summary";
import { routingEntries } from "@t3tools/shared/flywheel/providers";
import { readQuota, reserveHolds, providerHeld } from "@t3tools/shared/flywheel/flywheelQuota";
import { decodeFlywheelConfig } from "@t3tools/shared/flywheel/flywheelModel";
import {
  resumeRunForWork,
  UNAVAILABLE_OR_SETTLED_DETAIL,
  withEvent,
  withIterationCheckpoint,
  withPendingRevert,
  withRevertResult,
  withStatus,
  type FlywheelRun,
} from "@t3tools/shared/flywheel/run";
import {
  encodeFlywheelDesktopMarker,
  flywheelDesktopMarker,
  flywheelDesktopMarkerSession,
  type FlywheelDesktopMarkerEnded,
  type FlywheelDesktopMarkerSession,
} from "@t3tools/shared/flywheel/desktopMarker";
import { DispatchModeLimit } from "./DispatchModeLimit.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import { ProjectStoreV2 } from "./ProjectStore.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { UsageLimitSources } from "../usage/UsageLimitSources.ts";
import { Scheduler } from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import { verifyWorkspace } from "./FlywheelVerification.ts";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(FlywheelSession));
const encodeSession = Schema.encodeSync(Schema.fromJsonString(FlywheelSession));
const encode = (run: FlywheelRun) => encodeSession({ ...run, schemaVersion: 1 });
const decodePreferences = Schema.decodeUnknownOption(Schema.fromJsonString(FlywheelPreferences));
const encodePreferences = Schema.encodeSync(Schema.fromJsonString(FlywheelPreferences));
type SessionRow = { thread_id: ThreadId; state: string };
const VISIBILITY_EVENTS = new Set([
  "thread.archived",
  "thread.unarchived",
  "thread.settled",
  "thread.unsettled",
  "thread.deleted",
]);
const failure = (message: string) => new FlywheelError({ message });
const busy = (shell: OrchestrationV2ThreadShell) =>
  shell.activeRunId != null ||
  shell.activityRunStatus != null ||
  ["preparing", "queued", "starting", "running", "waiting"].includes(shell.status) ||
  shell.pendingRuntimeRequest != null ||
  (shell.runningSubagentCount ?? 0) > 0 ||
  backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []);

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService;
  const projects = yield* ProjectStoreV2;
  const providers = yield* ProviderRegistry;
  const limits = yield* UsageLimitSources;
  const events = yield* OrchestratorV2;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  // Background usage polling normally needs a connected client lease. Share a bounded
  // refresh between autonomous sessions, outside the per-thread command lock.
  const refreshUsage = yield* Effect.cachedWithTTL(
    Effect.all([limits.refresh, providers.refreshUsageLimits()], {
      concurrency: "unbounded",
      discard: true,
    }).pipe(Effect.timeout("5 seconds"), Effect.ignore),
    "30 seconds",
  );
  const locks = yield* KeyedLock.make<ThreadId>();
  const changes = yield* PubSub.sliding<void>(1);
  const dirty = new Set<ThreadId>();
  const active = new Set<ThreadId>();
  const waiting = new Set<ThreadId>();
  const reverting = new Set<ThreadId>();
  const markerSessions = new Map<ThreadId, FlywheelDesktopMarkerSession>();
  let markerEnded: FlywheelDesktopMarkerEnded[] = [];
  const track = (id: ThreadId, run: FlywheelRun | null) => {
    if (run?.pendingRevert) {
      reverting.add(id);
      dirty.add(id);
    } else reverting.delete(id);
    if (run?.status === "running") active.add(id);
    else active.delete(id);
    if (run?.status === "paused" && run.quotaWait === true) waiting.add(id);
    else waiting.delete(id);
    const session = run ? flywheelDesktopMarkerSession(run) : null;
    if (session) markerSessions.set(id, session);
    else markerSessions.delete(id);
  };
  const inFlight = new Set<ThreadId>();
  const warned = new Set<ThreadId>();
  // Row decoding shares the enclosing database operation's span.
  const decodeRow = Effect.fnUntraced(function* (id: ThreadId, state: string) {
    const run = decode(state);
    if (Option.isSome(run) && run.value.threadId === id) return run.value;
    if (!warned.has(id)) {
      warned.add(id);
      yield* Effect.logWarning("Skipping malformed Flywheel session", { threadId: id });
    }
    return null;
  });
  yield* sql`CREATE TABLE IF NOT EXISTS flywheel_runs (
 thread_id TEXT PRIMARY KEY, state TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, staged TEXT
 )`;
  // Rows saved before schema versions have no value and read as version 1.
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(flywheel_runs)`;
  if (!columns.some((column) => column.name === "schema_version"))
    yield* sql`ALTER TABLE flywheel_runs ADD COLUMN schema_version INTEGER`;
  yield* sql`CREATE TABLE IF NOT EXISTS flywheel_preferences (
 id TEXT PRIMARY KEY, schema_version INTEGER NOT NULL, state TEXT NOT NULL, updated_at INTEGER NOT NULL
 )`;
  const initial =
    yield* sql<SessionRow>`SELECT thread_id,state FROM flywheel_runs WHERE status IN ('running','paused','awaitingApproval','reverting')`;
  for (const row of initial) {
    const run = yield* decodeRow(row.thread_id, row.state);
    track(row.thread_id, run);
    if (run?.status === "running") dirty.add(row.thread_id);
  }
  const config = yield* Effect.serviceOption(ServerConfig);
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const markerLock = yield* Semaphore.make(1);
  let lastMarker: string | null | undefined;
  // Electron can check this hint on last-window close without opening the server database.
  const syncDesktop = markerLock.withPermit(
    Effect.gen(function* () {
      if (Option.isNone(config) || config.value.mode !== "desktop" || Option.isNone(fs)) return;
      const now = yield* Clock.currentTimeMillis;
      markerEnded = markerEnded.filter((entry) => now - entry.at < 120_000);
      const marker = flywheelDesktopMarker([...markerSessions.values()], markerEnded);
      const content = marker ? encodeFlywheelDesktopMarker(marker) : null;
      if (content === lastMarker) return;
      const file = config.value.stateDir + "/flywheel.active";
      if (content !== null) {
        const temp = `${file}.${yield* Random.nextInt}.tmp`;
        yield* fs.value.writeFileString(temp, content, { flag: "wx" }).pipe(
          Effect.andThen(fs.value.rename(temp, file)),
          Effect.onError(() => fs.value.remove(temp, { force: true }).pipe(Effect.ignore)),
        );
      } else yield* fs.value.remove(file, { force: true });
      lastMarker = content;
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not update Flywheel desktop activity", { error }),
      ),
    ),
  );
  yield* syncDesktop;
  const list = Effect.fn("Flywheel.list")(
    function* (threadId: ThreadId | undefined) {
      const rows = threadId
        ? yield* sql<SessionRow>`SELECT thread_id,state FROM flywheel_runs WHERE thread_id=${threadId}`
        : yield* sql<SessionRow>`SELECT thread_id,state FROM flywheel_runs WHERE status!='ended' OR thread_id IN
 (SELECT thread_id FROM flywheel_runs WHERE status='ended' ORDER BY started_at DESC LIMIT 20) ORDER BY started_at DESC`;
      const runs: FlywheelSession[] = [];
      for (const row of rows) {
        const run = yield* decodeRow(row.thread_id, row.state);
        if (run) runs.push(run);
      }
      return runs;
    },
    Effect.mapError(() => failure("Could not load Flywheel sessions.")),
  );
  const read = Effect.fn("Flywheel.read")(function* (id: ThreadId) {
    const [row] = yield* sql<{
      state: string;
      staged: string | null;
    }>`SELECT state,staged FROM flywheel_runs WHERE thread_id=${id}`;
    // Missing sessions and unreadable saved rows have different mutation rules.
    if (!row) return undefined;
    const current = yield* decodeRow(id, row.state);
    if (!current || row.staged === null) return current;
    // The command receipt and message commit together. Reconcile a crash between dispatch and saving the next iteration.
    const staged = yield* decodeRow(id, row.staged);
    if (!staged) return current;
    const records = yield* threads.getThreadRecords(id, ["messages"]);
    const key = `flywheel:${id}:${staged.startedAt}:${staged.iteration}`;
    const recovered = records.messages.some((m) => m.id === key) ? staged : current;
    yield* save(recovered);
    return recovered;
  });
  const save = Effect.fn("Flywheel.save")(function* (
    run: FlywheelRun,
    outcome: FlywheelDesktopMarkerEnded["outcome"] = "stopped",
  ) {
    // Even an ended session can have a rollback to reconcile on restart.
    const status = run.pendingRevert ? "reverting" : run.status;
    yield* sql`INSERT INTO flywheel_runs(thread_id,state,status,started_at,staged,schema_version) VALUES (${run.threadId},${encode(run)},${status},${run.startedAt},NULL,1)
 ON CONFLICT(thread_id) DO UPDATE SET state=excluded.state,status=excluded.status,started_at=excluded.started_at,staged=NULL,schema_version=1`;
    if (
      run.status === "ended" &&
      markerSessions.has(run.threadId) &&
      Option.isSome(config) &&
      config.value.mode === "desktop"
    ) {
      const at = yield* Clock.currentTimeMillis;
      markerEnded.push({
        environmentId: run.environmentId,
        threadId: run.threadId,
        outcome,
        at,
      });
    }
    track(run.threadId, run);
    yield* syncDesktop;
    yield* PubSub.publish(changes, undefined);
  });
  const mutate = Effect.fn("Flywheel.mutate")(
    function* (input: FlywheelMutation) {
      const { threadId: id, action } = input;
      const current = yield* read(id);
      if (
        current?.pendingRevert &&
        ["start", "clear", "resume", "mode", "revert"].includes(action.type)
      )
        return yield* failure("Wait for the pending revert to finish.");
      if (current === null && action.type !== "start" && action.type !== "clear")
        return yield* failure("This session's saved data is unreadable. Clear it to start again.");
      if (action.type === "start" || action.type === "import") {
        if (current && (action.type === "import" || current.startedAt === input.startedAt))
          return current;
        if (current && current.status !== "ended")
          return yield* failure("This thread already has a session.");
        const run = action.run;
        if (run.threadId !== id || run.startedAt !== input.startedAt)
          return yield* failure("Invalid session identity.");
        const shell = yield* threads.getThreadShell(id);
        if (!shell) return yield* failure("Thread unavailable.");
        const decoded = decodeFlywheelConfig(run.config);
        const config = action.type === "import" ? { ...decoded, verificationCommand: "" } : decoded;
        const next = {
          ...run,
          pendingRevert: null,
          summary: sampleUsage(run, yield* providers.getProviders, yield* limits.current),
          config,
          autonomy: run.autonomy ?? config.autonomy,
          buildRuntimeMode: run.buildRuntimeMode ?? shell.runtimeMode,
        };
        yield* save(next);
        dirty.add(id);
        return next;
      }
      if (action.type === "clear" && (current === null || current?.startedAt === input.startedAt)) {
        if (current && current.status !== "ended")
          return yield* failure("Stop the session before clearing it.");
        yield* sql`DELETE FROM flywheel_runs WHERE thread_id=${id}`;
        track(id, null);
        dirty.delete(id);
        woken.delete(id);
        yield* syncDesktop;
        yield* PubSub.publish(changes, undefined);
        return null;
      }
      if (!current || current.startedAt !== input.startedAt)
        return yield* failure("Session changed. Refresh and try again.");
      if (action.type === "revert") return yield* revert(current, action.iteration);
      let next = applyAction(current, action);
      if (action.type === "configure" && next.quotaWait && next.config?.autoResume === false)
        next = { ...next, quotaWait: false };
      if (
        next !== current &&
        (next.lead.instanceId !== current.lead.instanceId || action.type === "stop")
      ) {
        const records =
          action.type === "stop"
            ? yield* threads.getThreadRecords(id, ["messages", "runs", "subagents"])
            : undefined;
        next = {
          ...next,
          summary: sampleUsage(next, yield* providers.getProviders, yield* limits.current, records),
        };
      }
      if (next !== current) {
        yield* save(next, action.type === "accept" ? "finished" : "stopped");
        dirty.add(id);
      }
      return next;
    },
    (effect, input) => locks.withLock(input.threadId, effect),
    Effect.mapError((error) =>
      error._tag === "FlywheelError" ? error : failure("Could not update Flywheel."),
    ),
  );

  const revert = Effect.fn("Flywheel.revert")(function* (run: FlywheelRun, iteration: number) {
    const recorded = run.iterationCheckpoints?.[String(iteration)];
    if (!recorded) return yield* failure(`Iteration ${iteration} has no checkpoint to revert to.`);
    const shell = yield* threads.getThreadShell(run.threadId);
    if (!shell) return yield* failure("Thread unavailable.");
    if (busy(shell)) return yield* failure("Wait for the current turn to finish before reverting.");
    const checkpointId = CheckpointId.make(recorded);
    const { checkpoints } = yield* threads.getThreadRecords(run.threadId, ["checkpoints"], {
      checkpointIds: [checkpointId],
    });
    const checkpoint = checkpoints.find((candidate) => candidate.id === checkpointId);
    if (!checkpoint || checkpoint.status !== "ready")
      return yield* failure(`The checkpoint for iteration ${iteration} is no longer available.`);
    const requestId = CommandId.make(
      `flywheel:revert:${run.threadId}:${iteration}:${yield* Random.nextInt}`,
    );
    const pending = withPendingRevert(run, { iteration, requestId });
    // Save before dispatch so a crash after the command commits cannot lose the request.
    yield* save(pending);
    yield* threads
      .dispatch({
        type: "checkpoint.rollback",
        commandId: requestId,
        threadId: run.threadId,
        scopeId: checkpoint.scopeId,
        checkpointId: checkpoint.id,
      })
      .pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Flywheel revert failed", { threadId: run.threadId, error }),
        ),
        Effect.mapError((error) =>
          failure(
            `Could not revert to iteration ${iteration}${error.message ? `: ${error.message}` : "."}`,
          ),
        ),
        Effect.tapError(() => save(run)),
      );
    return pending;
  });

  const reconcileRevert = Effect.fn("Flywheel.reconcileRevert")(function* (id: ThreadId) {
    const run = yield* read(id);
    if (!run?.pendingRevert) return;
    const { requestId } = run.pendingRevert;
    // Reverting the latest checkpoint may not roll back any runs. Only the worker's
    // persisted result distinguishes that success from a request still in the queue.
    const rollback = (yield* outbox.listByCommandId(requestId)).find(
      (effect) => effect.threadId === id && effect.request.type === "provider-thread.rollback",
    );
    const { thread } = yield* threads.getThreadRecords(id, []);
    if (thread.rollbackFailure?.requestId === requestId) {
      yield* save(withRevertResult(run, thread.rollbackFailure.message));
    } else if (rollback?.status === "pending" || rollback?.status === "running") {
      dirty.add(id);
    } else if (rollback?.status !== "succeeded") {
      yield* save(withRevertResult(run, "The checkpoint rollback did not complete."));
    } else if (thread.rollbackUnrestored?.requestId === requestId) {
      yield* save(
        withRevertResult(
          run,
          `Could not restore ${thread.rollbackUnrestored.repositories.join(", ")}.`,
        ),
      );
    } else {
      yield* save(withRevertResult(run, null));
    }
  });

  const preferenceChanges = yield* PubSub.sliding<void>(1);
  const getPreferences = Effect.fn("Flywheel.getPreferences")(
    function* () {
      const [row] = yield* sql<{
        state: string;
      }>`SELECT state FROM flywheel_preferences WHERE id='default'`;
      if (!row) return null;
      const preferences = decodePreferences(row.state);
      if (Option.isSome(preferences)) return preferences.value;
      yield* Effect.logWarning("Skipping malformed Flywheel preferences");
      return null;
    },
    Effect.mapError(() => failure("Could not load Flywheel preferences.")),
  );
  const setPreferences = Effect.fn("Flywheel.setPreferences")(
    function* ({ preferences }: FlywheelPreferencesSetInput) {
      // A verification command runs on this machine, so only a session start may carry one.
      const next: FlywheelPreferences = {
        ...preferences,
        schemaVersion: 1,
        config: { ...decodeFlywheelConfig(preferences.config), verificationCommand: "" },
        presets: preferences.presets.filter((preset) => !preset.builtIn),
      };
      yield* sql`INSERT INTO flywheel_preferences(id,schema_version,state,updated_at) VALUES ('default',1,${encodePreferences(next)},${next.updatedAt})
 ON CONFLICT(id) DO UPDATE SET schema_version=excluded.schema_version,state=excluded.state,updated_at=excluded.updated_at`;
      yield* PubSub.publish(preferenceChanges, undefined);
      return next;
    },
    Effect.mapError(() => failure("Could not save Flywheel preferences.")),
  );
  const subscribePreferences = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(preferenceChanges);
        return Stream.concat(
          Stream.fromEffect(getPreferences()),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => getPreferences())),
        );
      }),
    );

  const blockedForDelegation = Effect.fn("Flywheel.blockedForDelegation")(function* (
    parent: ThreadId,
    target: ModelSelection,
  ) {
    let id: ThreadId | null = parent;
    const visited = new Set<ThreadId>();
    while (id && !visited.has(id)) {
      const threadId: ThreadId = id;
      visited.add(threadId);
      const blocked = yield* locks.withLock(
        threadId,
        Effect.gen(function* () {
          const run = yield* read(threadId);
          if (!run || run.status === "ended") return false;
          const snapshots = yield* providers.getProviders;
          const sources = yield* limits.current;
          const floor = decodeFlywheelConfig(run.config).reserves.sessionPercent;
          const holds = reserveHolds(
            run.reserveHolds ?? [],
            [run.lead, target],
            floor,
            (selection) => readQuota(selection, snapshots, sources),
          );
          if (
            holds.length !== (run.reserveHolds?.length ?? 0) ||
            holds.some((entry, index) => entry !== run.reserveHolds?.[index])
          ) {
            yield* save({ ...run, reserveHolds: holds });
            dirty.add(threadId);
          }
          const hardLimit = run.limitedProviders?.[target.instanceId];
          return (
            hardLimit === null ||
            (hardLimit !== undefined && hardLimit > (yield* Clock.currentTimeMillis)) ||
            providerHeld(holds, target.instanceId)
          );
        }),
      );
      if (blocked) return true;
      const shell = yield* threads.getThreadShell(threadId);
      id = shell?.lineage.relationshipToParent === "subagent" ? shell.lineage.parentThreadId : null;
    }
    return false;
  });

  // Interrupt only the exact Flywheel turn. Another user turn may have started
  // between the meter update and this check. Never stop it or replay its work.
  const pauseAtReserve = Effect.fn("Flywheel.pauseAtReserve")(function* (
    live: FlywheelRun,
    shell: OrchestrationV2ThreadShell,
  ) {
    const runId = shell.activeRunId;
    if (!runId || shell.status !== "running" || shell.pendingRuntimeRequest || live.resumeRequested)
      return;
    const snapshots = yield* providers.getProviders;
    const sources = yield* limits.current;
    const config = decodeFlywheelConfig(live.config);
    const holds = reserveHolds(
      live.reserveHolds ?? [],
      [live.lead],
      config.reserves.sessionPercent,
      (selection) => readQuota(selection, snapshots, sources),
    );
    if (!providerHeld(holds, live.lead.instanceId)) return;
    const { runs } = yield* threads.getThreadRecords(live.threadId, ["runs"], { runIds: [runId] });
    const prompt =
      live.iteration === 1
        ? live.startMessageId
        : `flywheel:${live.threadId}:${live.startedAt}:${live.iteration}`;
    const current = runs.find((candidate) => candidate.id === runId);
    if (
      !current ||
      current.userMessageId !== prompt ||
      current.providerInstanceId !== live.lead.instanceId
    )
      return;
    const commandId = CommandId.make(`flywheel:reserve:${runId}`);
    if (live.reserveRunId === runId && (yield* threads.hasReceipt(commandId))) return;
    if (live.reserveRunId !== runId)
      yield* save(
        withEvent(
          { ...live, reserveHolds: holds, reserveRunId: runId },
          "Preparing context handoff",
          `${live.lead.instanceId} reached its five-hour reserve. New delegations are blocked until the window refills.`,
        ),
      );
    yield* threads.dispatch({
      type: "run.interrupt",
      threadId: live.threadId,
      commandId,
      runId,
      reason: "Flywheel five-hour reserve reached",
    });
  });
  const advance = Effect.fn("Flywheel.advance")(function* (
    id: ThreadId,
    gate?: { passed: boolean; tail: string; state: string; cwd: string },
  ) {
    const live = yield* read(id);
    if (!live || live.status !== "running") return;
    const shell = yield* threads.getThreadShell(id);
    if (!shell || shell.archivedAt !== null || shell.settledOverride === "settled") {
      yield* save(withStatus({ ...live, statusDetail: UNAVAILABLE_OR_SETTLED_DETAIL }, "paused"));
      return;
    }
    if (busy(shell)) {
      yield* pauseAtReserve(live, shell);
      return;
    }
    const limited = shell.status === "failed" && shell.lastErrorClass === "usage_limit";
    const resetAt = Date.parse(shell.usageLimitResetAt ?? "");
    if (yield* threads.hasUnsettledCheckpointCapture(id)) {
      dirty.add(id);
      return;
    }
    const projection = yield* threads.getThreadRecords(id, [
      "messages",
      "runs",
      "turnItems",
      "subagents",
    ]);
    const snapshots = yield* Effect.filter(yield* providers.getProviders, (provider) =>
      threads.isProviderInstanceEnabledForProject({
        projectId: shell.projectId,
        instanceId: provider.instanceId,
      }),
    );
    const sources = yield* limits.current;
    if (
      gate &&
      (gate.state !== encode(live) ||
        gate.cwd !==
          (shell.worktreePath ??
            Option.getOrUndefined(yield* projects.get(shell.projectId))?.workspaceRoot))
    ) {
      dirty.add(id);
      return;
    }
    const recorded = withIterationCheckpoint(live, projection.runs);
    const measured = {
      ...recorded,
      summary: sampleUsage(recorded, snapshots, sources, projection),
    };
    const result = advanceFlywheel(
      measured,
      projection,
      shell.runtimeMode,
      routingEntries(snapshots),
      snapshots,
      sources,
      undefined,
      gate,
      limited ? { resetAt: Number.isFinite(resetAt) ? resetAt : null } : undefined,
    );
    if (result.verify) {
      const project = yield* projects.get(shell.projectId);
      const cwd = shell.worktreePath ?? Option.getOrUndefined(project)?.workspaceRoot;
      if (!cwd) {
        yield* save(
          withStatus({ ...live, statusDetail: "Verification workspace unavailable." }, "paused"),
        );
        return;
      }
      return { script: result.verify, cwd, state: encode(live) };
    }
    if (result.run === measured) {
      if (recorded !== live) yield* save(measured);
      return;
    }
    const turn = result.turn;
    if (!turn) {
      yield* save(result.run, result.outcome);
      return;
    }
    // Record the new provider's baseline before its first turn spends any quota.
    const staged =
      result.run.lead.instanceId === live.lead.instanceId
        ? result.run
        : {
            ...result.run,
            summary: sampleUsage(result.run, snapshots, sources, projection),
          };
    yield* sql`UPDATE flywheel_runs SET staged=${encode(staged)} WHERE thread_id=${id}`;
    const sent = yield* Effect.gen(function* () {
      if (shell.runtimeMode !== turn.runtimeMode)
        yield* threads.dispatch({
          type: "thread.runtime-mode.set",
          threadId: id,
          commandId: CommandId.make(turn.commandId + ":runtime"),
          runtimeMode: turn.runtimeMode,
        });
      if (shell.interactionMode !== turn.interactionMode)
        yield* threads.dispatch({
          type: "thread.interaction-mode.set",
          threadId: id,
          commandId: CommandId.make(turn.commandId + ":interaction"),
          interactionMode: turn.interactionMode,
        });
      yield* threads
        .dispatch({
          type: "message.dispatch",
          threadId: id,
          commandId: turn.commandId,
          messageId: turn.message.messageId,
          createdBy: "agent",
          creationSource: "server",
          text: turn.message.text,
          attachments: [],
          modelSelection: turn.modelSelection,
          dispatchMode: { type: "start_immediately" },
        })
        .pipe(
          Effect.provideService(DispatchModeLimit, {
            runtimeMode: turn.runtimeMode,
            interactionMode: turn.interactionMode,
          }),
        );
    }).pipe(Effect.result);
    yield* save(sent._tag === "Failure" ? rollbackIteration(result.run, live, result.run) : staged);
  });
  const tick = Effect.fn("Flywheel.tick")(function* (id: ThreadId) {
    if (inFlight.has(id)) return;
    inFlight.add(id);
    yield* Effect.gen(function* () {
      dirty.delete(id);
      if (reverting.has(id)) return yield* locks.withLock(id, reconcileRevert(id));
      if (!active.has(id)) return;
      yield* refreshUsage;
      const request = yield* locks.withLock(id, advance(id));
      if (!request) return;
      const result = yield* verifyWorkspace(request.cwd, request.script);
      yield* locks.withLock(id, advance(id, { ...request, ...result }));
    }).pipe(Effect.ensuring(Effect.sync(() => inFlight.delete(id))));
  });
  const sweep = Effect.fn("Flywheel.sweep")(function* () {
    if (markerEnded.length) yield* syncDesktop;
    yield* Effect.forEach(
      [...dirty],
      (id) =>
        tick(id).pipe(
          Effect.catchCause((cause) => {
            dirty.add(id);
            return Effect.logWarning("Flywheel iteration failed", { id, cause });
          }),
        ),
      { concurrency: 8, discard: true },
    );
  });
  // An overnight session that ran every approved model down to its reserve resumes once one refills.
  const woken = new Map<ThreadId, number>();
  const wake = Effect.fn("Flywheel.wake")(function* () {
    if (!waiting.size) return;
    yield* refreshUsage;
    yield* Effect.forEach(
      [...waiting],
      (id) =>
        locks.withLock(
          id,
          Effect.gen(function* () {
            const run = yield* read(id);
            if (!run || run.status !== "paused" || !run.quotaWait) return;
            const shell = yield* threads.getThreadShell(id);
            if (!shell) return;
            const snapshots = yield* Effect.filter(yield* providers.getProviders, (provider) =>
              threads.isProviderInstanceEnabledForProject({
                projectId: shell.projectId,
                instanceId: provider.instanceId,
              }),
            );
            if (!quotaRecovered(run, routingEntries(snapshots), snapshots, yield* limits.current))
              return;
            const now = yield* Clock.currentTimeMillis;
            const lastWake = woken.get(id);
            if (lastWake !== undefined && lastWake > now - 10 * 60_000) return;
            woken.set(id, now);
            const resumed = resumeRunForWork(run, now);
            yield* save(
              withEvent(
                { ...resumed, limitedProviders: run.limitedProviders ?? {} },
                "Quota available",
                "Resuming automatically.",
              ),
            );
            dirty.add(id);
          }),
        ),
      { discard: true },
    );
  });
  // advance() marks running sessions on its next pass; a paused one is never advanced, so archiving,
  // settling or deleting its thread marks it here, and restoring the thread clears the mark.
  const syncThreadVisibility = Effect.fn("Flywheel.syncThreadVisibility")(
    function* (id: ThreadId) {
      const run = yield* read(id);
      if (!run || run.status === "ended" || run.status === "running") return;
      const shell = yield* threads.getThreadShell(id);
      const unavailable =
        !shell || shell.archivedAt !== null || shell.settledOverride === "settled";
      const marked = run.statusDetail === UNAVAILABLE_OR_SETTLED_DETAIL;
      if (unavailable && !marked)
        yield* save({ ...run, statusDetail: UNAVAILABLE_OR_SETTLED_DETAIL });
      else if (!unavailable && marked) yield* save({ ...run, statusDetail: null });
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not update a Flywheel session's thread visibility", { cause }),
    ),
  );
  const subscribe = (threadId?: ThreadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(list(threadId)),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list(threadId))),
        );
      }),
    );
  const start = Effect.gen(function* () {
    const scheduler = yield* Scheduler;
    let nextSample = 0;
    // Threads archived while the server was down, or before sessions were marked, get no event.
    yield* forkParked(
      list(undefined).pipe(
        Effect.flatMap((runs) =>
          Effect.forEach(
            runs.filter((run) => run.status !== "ended"),
            (run) => syncThreadVisibility(run.threadId),
            { discard: true },
          ),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not check Flywheel sessions' threads", { cause }),
        ),
      ),
    );
    yield* forkParked(
      Stream.runForEach(events.streamDomainEvents, (event) =>
        Effect.gen(function* () {
          if (
            active.has(event.threadId) &&
            !event.type.startsWith("turn-item.") &&
            !event.type.startsWith("message.")
          )
            dirty.add(event.threadId);
          if (VISIBILITY_EVENTS.has(event.type)) yield* syncThreadVisibility(event.threadId);
        }),
      ),
    );
    // A long verification must not hold the scheduler permit for unrelated threads.
    const scope = yield* Effect.scope;
    yield* scheduler.register(
      "flywheel",
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (now >= nextSample) {
          for (const id of active) dirty.add(id);
          nextSample = now + 30000;
          yield* Effect.forkIn(
            wake().pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Flywheel quota resume failed", { cause }),
              ),
            ),
            scope,
          );
        }
        if (dirty.size || markerEnded.length) yield* Effect.forkIn(sweep(), scope);
      }),
    );
  });
  const ownsRecovery = Effect.fn("Flywheel.ownsRecovery")(function* (id: ThreadId) {
    const [row] = yield* sql<{
      status: string;
    }>`SELECT status FROM flywheel_runs WHERE thread_id=${id}`;
    return row !== undefined && row.status !== "ended";
  });
  const handlers = {
    [WS_METHODS.flywheelSubscribe]: ({ threadId }: { readonly threadId?: ThreadId }) =>
      subscribe(threadId),
    [WS_METHODS.flywheelMutate]: (input: FlywheelMutation) => mutate(input),
    [WS_METHODS.flywheelPreferencesGet]: () => getPreferences(),
    [WS_METHODS.flywheelPreferencesSet]: (input: FlywheelPreferencesSetInput) =>
      setPreferences(input),
    [WS_METHODS.flywheelPreferencesSubscribe]: () => subscribePreferences(),
  };
  return {
    list,
    mutate,
    subscribe,
    getPreferences,
    setPreferences,
    subscribePreferences,
    sweep,
    tick,
    wake,
    start,
    ownsRecovery,
    handlers,
    blockedForDelegation,
  };
});
export class FlywheelService extends Context.Service<
  FlywheelService,
  Effect.Success<typeof make>
>()("t3/orchestration-v2/FlywheelService") {}
export const layer = Layer.effect(
  FlywheelService,
  Effect.gen(function* () {
    const service = yield* make;
    yield* service.start;
    return service;
  }),
).pipe(Layer.provide(EffectOutbox.layer));
