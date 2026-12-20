import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Process from "../processRunner.ts";
import { verifyWorkspace } from "./FlywheelVerification.ts";
import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  CommandId,
  EventId,
  TurnItemId,
  MessageId,
  NodeId,
  FlywheelRpcGroup,
  WS_METHODS,
  EnvironmentId,
  type FlywheelSession,
  type ServerProvider,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts";

import * as RpcTest from "effect/rpc/RpcTest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { ServerConfig } from "../config.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";

import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import { makeFlywheelDelegationGuard } from "../mcp/FlywheelDelegation.ts";
import * as Flywheel from "./FlywheelService.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";
import * as Projects from "./ProjectStore.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import { UsageLimitSources } from "../usage/UsageLimitSources.ts";

import { EventSinkV2 } from "./EventSink.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as DateTime from "effect/DateTime";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import { DEFAULT_FLYWHEEL_CONFIG } from "@t3tools/shared/flywheel/flywheelModel";
import { parseFlywheelDesktopMarker } from "@t3tools/shared/flywheel/desktopMarker";
import { resolveInteractionMode, resolveRuntimeMode } from "../mcp/delegatedTaskModes.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for metadata commands"),
} as ProviderAdapter.ProviderAdapter["Service"];
const gemini = ProviderInstanceId.make("antigravity");
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "flywheel" },
    ProviderAdapterRegistry.layerFromAdapters([
      adapter,
      { ...adapter, instanceId: gemini, driver: ProviderDriverKind.make("antigravity") },
    ]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: ProviderReplayHarness.enabledInstanceSettings({
        driver: ProviderDriverKind.make("antigravity"),
        modelSelection: { instanceId: gemini },
      }),
    },
  ),
);

const dependencies = Layer.mergeAll(
  layerTest,
  Projects.layer.pipe(Layer.provide(layerDatabase)),
  Providers.layerEmpty,
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- these sessions run with no usage sources configured.
  Layer.mock(UsageLimitSources)({
    current: Effect.succeed([]),
    refresh: Effect.void,
    streamChanges: Stream.empty,
  }),
  Process.layer.pipe(Layer.provide(NodeServices.layer)),
);
const prepare = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make("thread:flywheel");
  const lead = { instanceId, model: "gpt-5" };
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create-flywheel"),
    threadId,
    projectId: ProjectId.make("project:flywheel"),
    title: "Session",
    modelSelection: lead,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const run: FlywheelSession = {
    threadId,
    threadKey: "env:" + threadId,
    environmentId: EnvironmentId.make("env"),
    startedAt: 1,
    objective: "Check",
    profile: "auto",
    iteration: 1,
    maxIterations: 0,
    deadlineAt: null,
    lead,
    originalLead: lead,
    pendingSwitch: null,
    status: "running",
    statusDetail: null,
    lowEffort: false,
    handledMessageIds: [],
    events: [],
    decisions: [],
    panelOpen: true,
    config: DEFAULT_FLYWHEEL_CONFIG,
  };
  return { orchestrator, threadId, run };
});
it.effect(
  "recovers a running session, synchronizes clients and serializes concurrent continuations",
  () =>
    Effect.gen(function* () {
      const { orchestrator, threadId, run } = yield* prepare;
      const service = yield* Flywheel.make;
      const connect = RpcTest.makeClient(FlywheelRpcGroup).pipe(
        Effect.provide(FlywheelRpcGroup.toLayer(service.handlers)),
      );
      const desktop = yield* connect;
      const remote = yield* connect;
      const identity = { threadId, startedAt: 1 };
      yield* desktop[WS_METHODS.flywheelMutate]({ ...identity, action: { type: "start", run } });
      assert.deepEqual(yield* service.list(ThreadId.make("other")), []);
      const client = () =>
        remote[WS_METHODS.flywheelSubscribe]({ threadId }).pipe(
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
      assert.equal((yield* client())[0]?.status, "running");
      yield* desktop[WS_METHODS.flywheelMutate]({ ...identity, action: { type: "pause" } });
      assert.equal((yield* client())[0]?.status, "paused");
      yield* desktop[WS_METHODS.flywheelMutate]({
        ...identity,
        action: { type: "mode", mode: "consult" },
      });
      yield* desktop[WS_METHODS.flywheelMutate]({ ...identity, action: { type: "resume" } });
      const restarted = yield* Flywheel.make;
      yield* Effect.all([restarted.sweep(), restarted.tick(threadId), restarted.tick(threadId)], {
        concurrency: "unbounded",
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(projection.thread.interactionMode, "plan");
      assert.equal(projection.thread.runtimeMode, "approval-required");
      assert.equal(projection.messages.length, 1);
      assert.equal(projection.messages[0]?.id, "flywheel:thread:flywheel:1:2");
      assert.equal((yield* restarted.list(undefined))[0]?.iteration, 2);
      assert.equal(yield* resolveInteractionMode("plan", "inherit"), "plan");
      assert.equal(
        (yield* resolveInteractionMode("plan", "default").pipe(Effect.flip)).code,
        "interaction_mode_escalation_denied",
      );
      assert.equal(
        (yield* resolveRuntimeMode("approval-required", "full-access").pipe(Effect.flip)).code,
        "runtime_mode_escalation_denied",
      );
    }).pipe(Effect.provide(dependencies)),
);

it.live("runs the opt-in gate with real exit codes and bounded failure evidence", () =>
  Effect.gen(function* () {
    const passed = yield* verifyWorkspace(".", 'node -e "process.exit(0)"');
    assert.isTrue(passed.passed);
    const failed = yield* verifyWorkspace(".", 'node -e "console.log(12345);process.exit(1)"');
    assert.isFalse(failed.passed);
    assert.include(failed.tail, "12345");
  }).pipe(Effect.provide(Process.layer.pipe(Layer.provide(NodeServices.layer)))),
);

it.effect.each([false, true])(
  "fails over to Gemini once on a Codex limit (partial reply with steering: %s)",
  (steered) =>
    Effect.gen(function* () {
      const { orchestrator, threadId, run: session } = yield* prepare;
      const scenario = "flywheel";
      const events = yield* EventSinkV2;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`recovery:message:${scenario}`),
        threadId,
        messageId: MessageId.make(`recovery:message:${scenario}`),
        text: "Work on this.",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const run = projection.runs[0]!;
      const now = yield* DateTime.now;
      const resetAt = DateTime.formatIso(DateTime.add(now, { minutes: 1 }));
      yield* events.write({
        commandId: CommandId.make(`recovery:failure:${scenario}`),
        events: [
          ...(steered
            ? ["Use the other provider", "Preserve my changes", "Working on it"].map(
                (text, index) => ({
                  id: EventId.make("steer-event-" + index),
                  type: "message.updated" as const,
                  threadId,
                  occurredAt: now,
                  payload: {
                    ...projection.messages[0]!,
                    id: MessageId.make("steer-" + index),
                    runId: run.id,
                    role: index === 2 ? ("assistant" as const) : ("user" as const),
                    createdBy: index === 2 ? ("agent" as const) : ("user" as const),
                    text,
                    createdAt: DateTime.add(now, { milliseconds: index + 1 }),
                  },
                }),
              )
            : []),
          {
            id: EventId.make(`recovery:run:${scenario}`),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: { ...run, status: "failed", completedAt: now },
          },
          {
            id: EventId.make(`recovery:error:${scenario}`),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`recovery:error:${scenario}`),
              type: "error",
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "failed",
              title: "Usage limit reached",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              failure: {
                class: "usage_limit",
                message: "Plan limit reached.",
                code: "usageLimitExceeded",
                retryable: null,
                resetAt,
              },
            },
          },
        ],
      });

      const registry = yield* Providers.ProviderRegistry;
      const service = yield* Flywheel.make.pipe(
        Effect.provideService(Providers.ProviderRegistry, {
          ...registry,
          getProviders: Effect.succeed([
            {
              instanceId: gemini,
              driver: ProviderDriverKind.make("antigravity"),
              enabled: true,
              installed: true,
              status: "ready" as const,
              auth: { status: "authenticated" as const },
              version: null,
              checkedAt: "2026-01-01T00:00:00.000Z",
              models: [
                { slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false, capabilities: {} },
              ],
              slashCommands: [],
              skills: [],
            },
          ]),
        }),
      );
      yield* service.mutate({
        threadId,
        startedAt: session.startedAt,
        action: { type: "start", run: { ...session, startMessageId: run.userMessageId } },
      });
      yield* service.tick(threadId);
      yield* service.tick(threadId);
      const [latest] = yield* service.list(threadId);
      assert.equal(latest?.lead.instanceId, gemini, latest?.statusDetail ?? "expected a handoff");
      const updated = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(updated.runs.length, 2);
      assert.equal(updated.runs[1]?.modelSelection.instanceId, gemini);
      const handoff =
        updated.messages.find((m) => m.id === updated.runs[1]?.userMessageId)?.text ?? "";
      assert.include(handoff, "usage limit");
      if (steered) {
        assert.include(handoff, "Use the other provider");
        assert.include(handoff, "Preserve my changes");
      }
    }).pipe(Effect.provide(dependencies)),
);

function meteredProviders(left: number | null): ServerProvider[] {
  const checkedAt = "2026-12-18T00:00:00.000Z";
  return [
    {
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      version: null,
      checkedAt,
      models: [],
      skills: [],
      slashCommands: [],
      usageLimits: {
        checkedAt,
        windows:
          left === null
            ? []
            : [
                {
                  kind: "session",
                  id: "five_hour",
                  label: "Session",
                  windowDurationMins: 300,
                  resetsAt: "2099-01-01T00:00:00.000Z",
                  usedPercent: 100 - left,
                },
              ],
      },
    },
  ];
}

it.effect(
  "keeps desktop alive through quota waits and briefly reports how each session ended",
  () =>
    Effect.gen(function* () {
      const { threadId, run } = yield* prepare;
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig;
      const file = config.stateDir + "/flywheel.active";
      // Null once no session is live and the marker is gone.
      const keepAlive = Effect.gen(function* () {
        if (!(yield* fs.exists(file))) return null;
        return parseFlywheelDesktopMarker(yield* fs.readFileString(file))?.keepAlive;
      });
      const registry = yield* Providers.ProviderRegistry;
      let left = 10;
      const create = Flywheel.make.pipe(
        Effect.provideService(ServerConfig, { ...config, mode: "desktop" }),
        Effect.provideService(Providers.ProviderRegistry, {
          ...registry,
          getProviders: Effect.sync(() => meteredProviders(left)),
        }),
      );
      const service = yield* create;
      const identity = { threadId, startedAt: run.startedAt };
      yield* service.mutate({
        ...identity,
        action: { type: "start", run: { ...run, reserveHolds: [run.lead], resumeRequested: true } },
      });
      assert.isTrue(yield* keepAlive);
      yield* service.tick(threadId);
      const [paused] = yield* service.list(threadId);
      assert.equal(paused?.status, "paused");
      assert.isTrue(paused?.quotaWait);
      assert.isTrue(yield* keepAlive);
      yield* fs.remove(file);
      const restarted = yield* create;
      const marker = parseFlywheelDesktopMarker(yield* fs.readFileString(file));
      assert.deepInclude(marker?.sessions[0], { threadId, status: "paused", quotaWait: true });
      const stopped = yield* restarted.mutate({ ...identity, action: { type: "stop" } });
      assert.isFalse(stopped?.quotaWait);
      assert.isFalse(yield* keepAlive);
      const readMarker = fs.readFileString(file).pipe(Effect.map(parseFlywheelDesktopMarker));
      assert.deepInclude((yield* readMarker)?.ended[0], { threadId, outcome: "stopped" });
      yield* restarted.mutate({ ...identity, action: { type: "mode", mode: "consult" } });
      assert.isTrue(yield* keepAlive);
      const manual = yield* restarted.mutate({ ...identity, action: { type: "pause" } });
      assert.isFalse(manual?.quotaWait);
      left = 95;
      yield* restarted.wake();
      assert.equal((yield* restarted.list(threadId))[0]?.status, "paused");
      assert.isFalse(yield* keepAlive);
      yield* restarted.mutate({ ...identity, action: { type: "stop" } });
      yield* restarted.mutate({ ...identity, action: { type: "clear" } });
      assert.deepInclude((yield* readMarker)?.ended.at(-1), { threadId, outcome: "stopped" });
      const objective = "- [ ] Verify";
      yield* restarted.mutate({
        ...identity,
        action: {
          type: "start",
          run: { ...run, objective, status: "paused", awaitingAcceptance: true },
        },
      });
      yield* restarted.mutate({
        ...identity,
        action: { type: "accept", objective, iteration: 1, approved: ["0"] },
      });
      assert.deepEqual(
        (yield* readMarker)?.ended.map((entry) => entry.outcome),
        ["stopped", "stopped", "finished"],
      );
      assert.isFalse(yield* keepAlive);
      yield* TestClock.adjust("2 minutes");
      yield* restarted.sweep();
      assert.isNull(yield* keepAlive);
    }).pipe(
      Effect.provide(
        Layer.merge(
          dependencies,
          ServerConfig.layerTest(".", { prefix: "flywheel-desktop-" }).pipe(
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
    ),
);

it.effect(
  "skips corrupt sessions at boot, on subscription and while waking a healthy neighbor",
  () =>
    Effect.gen(function* () {
      const { threadId, run } = yield* prepare;
      const sql = yield* SqlClient.SqlClient;
      const registry = yield* Providers.ProviderRegistry;
      const create = Flywheel.make.pipe(
        Effect.provideService(Providers.ProviderRegistry, {
          ...registry,
          getProviders: Effect.succeed(meteredProviders(95)),
        }),
      );
      const service = yield* create;
      yield* service.mutate({
        threadId,
        startedAt: run.startedAt,
        action: {
          type: "start",
          run: { ...run, status: "paused", quotaWait: true, reserveHolds: [run.lead] },
        },
      });
      yield* sql`INSERT INTO flywheel_runs (thread_id,state,status,started_at) VALUES ('broken','{','paused',2), ('invalid','{}','running',3)`;
      yield* sql`UPDATE flywheel_runs SET state=json_set(state, '$.config.providerRouting.codex', 'future-mode') WHERE thread_id=${threadId}`;
      const restarted = yield* create;
      const list = yield* restarted.subscribe().pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      assert.deepEqual(
        list.map((item) => item.threadId),
        [threadId],
      );
      assert.deepEqual(yield* restarted.list(ThreadId.make("broken")), []);
      assert.equal(list[0]?.config?.providerRouting?.codex, "normal");
      const broken = { threadId: ThreadId.make("broken"), startedAt: 2 };
      const error = yield* restarted
        .mutate({ ...broken, action: { type: "resume" } })
        .pipe(Effect.flip);
      assert.equal(
        error.message,
        "This session's saved data is unreadable. Clear it to start again.",
      );
      yield* restarted.mutate({ ...broken, action: { type: "clear" } });
      assert.isFalse(yield* restarted.ownsRecovery(broken.threadId));
      yield* restarted.wake();
      assert.equal((yield* restarted.list(undefined))[0]?.status, "running");
    }).pipe(Effect.provide(dependencies)),
);

it.effect(
  "persists a five-hour hold through restart and refuses new children until quota recovers",
  () =>
    Effect.gen(function* () {
      const { threadId, run } = yield* prepare;
      let left: number | null = 10;
      const registry = yield* Providers.ProviderRegistry;
      const create = Flywheel.make.pipe(
        Effect.provideService(Providers.ProviderRegistry, {
          ...registry,
          getProviders: Effect.sync(() => meteredProviders(left)),
        }),
      );
      const first = yield* create;
      yield* first.mutate({ threadId, startedAt: run.startedAt, action: { type: "start", run } });
      assert.isTrue(
        yield* first.blockedForDelegation(threadId, { instanceId, model: "gpt-6-luna" }),
      );
      left = 12;
      const recovered = yield* create;
      assert.equal(
        (yield* recovered.list(threadId))[0]?.reserveHolds?.[0]?.resetsAt,
        Date.parse("2099-01-01T00:00:00.000Z"),
      );
      const check = yield* makeFlywheelDelegationGuard.pipe(
        Effect.provideService(Flywheel.FlywheelService, recovered),
      );
      const error = yield* check(threadId, run.lead).pipe(Effect.flip);
      assert.include(error.message, "reserved by Flywheel");
      yield* check(threadId, { instanceId: gemini, model: "gemini-4-neon" });
      assert.isTrue(yield* recovered.blockedForDelegation(threadId, run.lead));
      assert.isFalse(
        yield* recovered.blockedForDelegation(threadId, {
          instanceId: gemini,
          model: "gemini-4-neon",
        }),
      );
      left = null;
      assert.isTrue(yield* recovered.blockedForDelegation(threadId, run.lead));
      left = 99;
      yield* check(threadId, run.lead);
      assert.isFalse(yield* recovered.blockedForDelegation(threadId, run.lead));
    }).pipe(Effect.provide(dependencies)),
);

it.effect(
  "interrupts the matching active turn at reserve and dispatches a single same-tier handoff",
  () =>
    Effect.gen(function* () {
      const { orchestrator, threadId, run } = yield* prepare;
      const events = yield* EventSinkV2;
      const messageId = MessageId.make("reserve:prompt");
      const lead = { instanceId, model: "gpt-6.3-astra" };
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        threadId,
        messageId,
        modelSelection: lead,
        commandId: CommandId.make("reserve:start"),
        text: "Work on this.",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      const current = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      const now = yield* DateTime.now;
      const status = (value: "running" | "interrupted") =>
        events.write({
          commandId: CommandId.make("reserve:" + value),
          events: [
            {
              id: EventId.make("reserve-event:" + value),
              type: "run.updated",
              threadId,
              occurredAt: now,
              payload: {
                ...current,
                status: value,
                startedAt: now,
                completedAt: value === "running" ? null : now,
              },
            },
          ],
        });
      yield* status("running");
      const checkedAt = DateTime.formatIso(now);
      const providers: ServerProvider[] = [instanceId, gemini].map((id) => ({
        instanceId: id,
        driver: ProviderDriverKind.make(id),
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        version: null,
        checkedAt,
        models: [
          { slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false, capabilities: {} },
        ],
        skills: [],
        slashCommands: [],
        usageLimits: {
          checkedAt,
          windows: [
            {
              kind: "session",
              id: "five_hour",
              label: "Session",
              windowDurationMins: 300,
              usedPercent: id === instanceId ? 90 : 20,
            },
          ],
        },
      }));
      const registry = yield* Providers.ProviderRegistry;
      const service = yield* Flywheel.make.pipe(
        Effect.provideService(Providers.ProviderRegistry, {
          ...registry,
          getProviders: Effect.succeed(providers),
        }),
      );
      yield* service.mutate({
        threadId,
        startedAt: run.startedAt,
        action: {
          type: "start",
          run: { ...run, lead, originalLead: lead, startMessageId: messageId },
        },
      });
      yield* service.tick(threadId);
      assert.equal((yield* service.list(threadId))[0]?.reserveRunId, current.id);
      yield* status("interrupted");
      yield* service.tick(threadId);
      yield* service.tick(threadId);
      const updated = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(updated.runs.length, 2);
      assert.equal(updated.runs[1]?.modelSelection.instanceId, gemini);
      assert.isTrue(yield* service.blockedForDelegation(threadId, lead));
    }).pipe(Effect.provide(dependencies)),
);

it.effect(
  "keeps checkpoints through queued and failed reverts, then reconciles success after restart",
  () =>
    Effect.gen(function* () {
      const { orchestrator, threadId, run } = yield* prepare;
      const events = yield* EventSinkV2;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("revert:prompt"),
        threadId,
        messageId: MessageId.make("revert:prompt"),
        text: "Work on this.",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      const turn = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      const now = yield* DateTime.now;
      const checkpoint = {
        id: CheckpointId.make("checkpoint:revert"),
        threadId,
        scopeId: CheckpointScopeId.make("scope:revert"),
        runId: turn.id,
        nodeId: NodeId.make("node:revert"),
        parentCheckpointId: null,
        ordinalWithinScope: 1,
        appRunOrdinal: 1,
        ref: CheckpointRef.make("checkpoint-ref:revert"),
        status: "ready" as const,
        files: [],
        capturedAt: now,
      };
      yield* events.write({
        commandId: CommandId.make("revert:capture"),
        events: [
          {
            id: EventId.make("revert:checkpoint"),
            type: "checkpoint.captured",
            threadId,
            occurredAt: now,
            payload: checkpoint,
          },
          {
            id: EventId.make("revert:run"),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: {
              ...turn,
              status: "completed",
              completedAt: now,
              checkpointId: checkpoint.id,
            },
          },
        ],
      });
      const threads = yield* ThreadManagementService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const { thread } = yield* orchestrator.getThreadRecords(threadId, []);
      const service = yield* Flywheel.make.pipe(
        Effect.provideService(ThreadManagementService, {
          ...threads,
          dispatch: (command) =>
            command.type === "checkpoint.rollback"
              ? events
                  .writeWithEffects({
                    commandId: command.commandId,
                    events: [
                      {
                        id: EventId.make(`queued:${command.commandId}`),
                        type: "thread.metadata-updated",
                        threadId,
                        occurredAt: now,
                        payload: {
                          ...thread,
                          rollbackRequestId: command.commandId,
                          rollbackFailure: null,
                        },
                      },
                    ],
                    effects: [
                      {
                        id: `rollback:${command.commandId}`,
                        commandId: command.commandId,
                        threadId,
                        request: {
                          type: "provider-thread.rollback",
                          providerThreadId: ProviderThreadId.make("provider:revert"),
                          checkpointId: command.checkpointId,
                          scopeId: command.scopeId,
                        },
                      },
                    ],
                  })
                  .pipe(
                    Effect.orDie,
                    Effect.map((storedEvents) => ({ sequence: 0, storedEvents })),
                  )
              : threads.dispatch(command),
        }),
      );
      const unrestorable = yield* Flywheel.make;
      const identity = { threadId, startedAt: run.startedAt };
      const checkpoints = { "1": checkpoint.id, "2": "checkpoint:later" };
      yield* service.mutate({
        ...identity,
        action: {
          type: "start",
          run: {
            ...run,
            iteration: 3,
            iterationCheckpoints: checkpoints,
            status: "awaitingApproval",
            pendingSwitch: run.lead,
            handoffTo: run.lead,
          },
        },
      });
      const revert = (iteration: number, target = service) =>
        target.mutate({ ...identity, action: { type: "revert", iteration } });
      assert.equal(
        (yield* revert(5).pipe(Effect.flip)).message,
        "Iteration 5 has no checkpoint to revert to.",
      );
      assert.equal(
        (yield* revert(2).pipe(Effect.flip)).message,
        "The checkpoint for iteration 2 is no longer available.",
      );
      assert.include(
        (yield* revert(1, unrestorable).pipe(Effect.flip)).message,
        "Could not revert to iteration 1",
      );
      const [unchanged] = yield* service.list(threadId);
      assert.equal(unchanged?.status, "awaitingApproval");
      assert.deepEqual(unchanged?.iterationCheckpoints, checkpoints);
      const pending = yield* revert(1);
      assert.equal(pending?.status, "paused");
      assert.isNull(pending?.pendingSwitch);
      assert.isNull(pending?.handoffTo);
      assert.equal(pending?.statusDetail, "Reverting to iteration 1");
      assert.deepEqual(pending?.iterationCheckpoints, checkpoints);
      const requestId = pending!.pendingRevert!.requestId;
      const workerId = "test-worker";
      const claim = outbox
        .claimNext({ workerId, lane: "housekeeping" })
        .pipe(Effect.map(Option.getOrThrow));
      const first = yield* claim;
      assert.deepInclude(first.request, {
        scopeId: checkpoint.scopeId,
        checkpointId: checkpoint.id,
      });
      assert.equal(first.commandId, requestId);
      yield* service.sweep();
      assert.deepEqual((yield* service.list(threadId))[0]?.pendingRevert, pending?.pendingRevert);
      yield* service.mutate({ ...identity, action: { type: "resume" } }).pipe(Effect.flip);
      yield* orchestrator.dispatch({
        type: "checkpoint.rollback.fail",
        commandId: CommandId.make("revert:failure"),
        threadId,
        requestId,
        message: "Git index locked.",
      });
      yield* outbox.fail({ effectId: first.id, workerId, error: "worker error" });
      yield* service.sweep();
      const [failed] = yield* service.list(threadId);
      assert.isNull(failed?.pendingRevert);
      assert.equal(failed?.status, "paused");
      assert.equal(failed?.events[0]?.title, "Revert to iteration 1 failed: Git index locked.");
      assert.deepEqual(failed?.iterationCheckpoints, checkpoints);
      const retry = yield* revert(1);
      assert.notEqual(retry?.pendingRevert?.requestId, requestId);
      const restarted = yield* Flywheel.make;
      yield* restarted.sweep();
      assert.deepEqual((yield* restarted.list(threadId))[0]?.pendingRevert, retry?.pendingRevert);
      const second = yield* claim;
      yield* outbox.succeed({ effectId: second.id, workerId });
      yield* restarted.sweep();
      const [reverted] = yield* restarted.list(threadId);
      assert.isNull(reverted?.pendingRevert);
      assert.equal(reverted?.status, "paused");
      assert.equal(reverted?.statusDetail, "Reverted to iteration 1");
      assert.equal(reverted?.events[0]?.title, "Reverted to iteration 1");
      assert.deepEqual(reverted?.iterationCheckpoints, { "1": checkpoint.id });
    }).pipe(Effect.provide(dependencies)),
);

it.effect("stores per-environment preferences without a verification command", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE flywheel_runs (thread_id TEXT PRIMARY KEY, state TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, staged TEXT)`;
    const service = yield* Flywheel.make;
    yield* Flywheel.make;
    const columns = yield* sql<{ name: string }>`PRAGMA table_info(flywheel_runs)`;
    assert.isTrue(columns.some((column) => column.name === "schema_version"));
    const client = yield* RpcTest.makeClient(FlywheelRpcGroup).pipe(
      Effect.provide(FlywheelRpcGroup.toLayer(service.handlers)),
    );
    const subscribed = () =>
      client[WS_METHODS.flywheelPreferencesSubscribe]({}).pipe(
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
    assert.isNull(yield* client[WS_METHODS.flywheelPreferencesGet]({}));
    assert.isNull(yield* subscribed());
    const settings = {
      duration: { kind: "minutes" as const, minutes: 240 },
      maxIterations: 0,
      autonomy: "build" as const,
      ciLevel: "milestones" as const,
    };
    const saved = yield* client[WS_METHODS.flywheelPreferencesSet]({
      preferences: {
        schemaVersion: 1,
        config: {
          ...DEFAULT_FLYWHEEL_CONFIG,
          verificationCommand: "vp run check",
          ciLevel: "milestones",
        },
        presets: [
          { id: "custom:nightly", name: "Nightly", builtIn: false, settings },
          { id: "overnight", name: "Overnight", builtIn: true, settings },
        ],
        updatedAt: 5,
        imported: true,
      },
    });
    assert.equal(saved.config.verificationCommand, "");
    assert.deepEqual(
      saved.presets.map((preset) => preset.id),
      ["custom:nightly"],
    );
    assert.deepEqual(yield* client[WS_METHODS.flywheelPreferencesGet]({}), saved);
    assert.deepEqual(yield* subscribed(), saved);
    const [row] = yield* sql<{ state: string }>`SELECT state FROM flywheel_preferences`;
    assert.notInclude(row?.state ?? "", "vp run check");
  }).pipe(Effect.provide(dependencies)),
);
