import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import { serverEnvironment } from "../../state/server";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  setModelSelection: null as ((value: unknown) => Promise<AtomCommandResult<void, unknown>>) | null,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => (value: unknown) => mocks.setModelSelection?.(value)) as never,
}));

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      threadShellAtom: ((ref: { threadId: string }) => shellAtom(ref.threadId)) as never,
    },
  };
});

import { render } from "../../../test/render";
import { queuedRunEditDraftId, useComposerDraftStore } from "../../composerDraftStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { FlywheelRunPanel } from "../../flywheel/FlywheelRunPanel";
import { prepareFlywheelSend } from "../../flywheel/flywheelSend";
import {
  flywheelConfigFor,
  flywheelThreadKey,
  receiveFlywheelPreferences,
  resumeRunForWork,
  updateFlywheelConfig,
  useFlywheelStore,
  withStatus,
} from "../../flywheel/flywheelStore";
import { useComposerSelection } from "./useComposerSelection";

// Kept alive so a shell set before the hook mounts is still there when it saves a pick.
const shellAtom = Atom.family((_threadId: string) => Atom.make<unknown>(null).pipe(Atom.keepAlive));

function setup() {
  const setModelSelection = vi.fn<(value: unknown) => Promise<AtomCommandResult<void, unknown>>>();
  mocks.setModelSelection = setModelSelection;
  return { setModelSelection };
}

const environmentId = EnvironmentId.make("environment-local");
const cursor = ProviderInstanceId.make("cursor");
const stored = createModelSelection(cursor, "claude-opus-5-5", [{ id: "effort", value: "medium" }]);

const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId: cursor,
    driver: ProviderDriverKind.make("cursor"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ slug: "auto-smart", name: "Auto", isCustom: false, capabilities: {} }],
    slashCommands: [],
    skills: [],
  },
];

// The hook reads only the thread's identity and stored selection.
function cursorThread(id: string) {
  return { environmentId, id: ThreadId.make(id), modelSelection: stored } as EnvironmentThreadShell;
}

function Picker(props: {
  thread: EnvironmentThreadShell;
  runtime: Parameters<typeof useComposerSelection>[0]["activeRuntime"];
  model?: string;
  settings?: UnifiedSettings;
  providers?: ReadonlyArray<ServerProvider>;
  draftTarget?: Parameters<typeof useComposerSelection>[0]["composerDraftTarget"];
}) {
  const { onProviderModelSelectStable } = useComposerSelection({
    environmentId,
    composerDraftTarget: props.draftTarget ?? scopeThreadRef(environmentId, props.thread.id),
    draftThread: null,
    activeThread: props.thread,
    activeRuntime: props.runtime,
    activeProjectSettings: { settings: { newWorktreesStartFromOrigin: false } },
    settings: props.settings ?? DEFAULT_UNIFIED_SETTINGS,
    providerStatuses: props.providers ?? providers,
    lockedProvider: null,
    supportsProviderSwitchingViaHandoff: true,
    multipleModelSelections: null,
    runtimeMode: "full-access",
    isLocalDraftThread: false,
    canOverrideServerThreadEnvMode: false,
    setPendingServerThreadEnvModeEntry: () => {},
    setPendingServerThreadStartFromOriginByThreadId: () => {},
    scheduleComposerFocus: () => {},
  });
  return (
    <button
      type="button"
      onClick={() =>
        onProviderModelSelectStable(
          props.thread.modelSelection.instanceId,
          props.model ?? stored.model,
        )
      }
    >
      Pick the model
    </button>
  );
}

it("saves a re-picked model again when its first save failed", async () => {
  const { setModelSelection } = setup();
  setModelSelection
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("offline"))))
    .mockResolvedValue(AsyncResult.success(undefined));
  const thread = cursorThread("thread-cursor-retry");
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker thread={thread} runtime={null} model="auto-smart" />
    </AppAtomRegistryProvider>,
  );
  const pick = page.getByRole("button", { name: "Pick the model" });
  await pick.click();
  await vi.waitFor(() => expect(setModelSelection).toHaveBeenCalledTimes(1));
  await pick.click();

  const autoSave = expect.objectContaining({
    input: {
      threadId: thread.id,
      modelSelection: expect.objectContaining({ instanceId: cursor, model: "auto-smart" }),
    },
  });
  await vi.waitFor(() => expect(setModelSelection.mock.calls).toEqual([[autoSave], [autoSave]]));
});

it("keeps a queued edit's model pick in its own draft", async () => {
  const { setModelSelection } = setup();
  const thread = cursorThread("thread-queued-edit");
  const threadRef = scopeThreadRef(environmentId, thread.id);
  const draftTarget = queuedRunEditDraftId(threadRef, RunId.make("queued-run"));
  await using _screen = await render(
    <Picker thread={thread} runtime={null} model="auto-smart" draftTarget={draftTarget} />,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();
  const store = useComposerDraftStore.getState();
  expect(store.getComposerDraft(draftTarget)?.modelSelectionByProvider[cursor]?.model).toBe(
    "auto-smart",
  );
  expect(store.getComposerDraft(threadRef)).toBeNull();
  expect(setModelSelection).not.toHaveBeenCalled();
});

it("keeps a started thread's hidden model when its checked row is picked again", async () => {
  const { setModelSelection } = setup();
  setModelSelection.mockResolvedValue(AsyncResult.success(undefined));
  const codex = ProviderInstanceId.make("codex");
  const sol = createModelSelection(codex, "gpt-6.1-sol", [{ id: "effort", value: "xhigh" }]);
  const thread = {
    environmentId,
    id: ThreadId.make("thread-hidden-model"),
    modelSelection: sol,
  } as EnvironmentThreadShell;
  const codexProviders: ReadonlyArray<ServerProvider> = [
    {
      ...providers[0]!,
      instanceId: codex,
      driver: ProviderDriverKind.make("codex"),
      models: [
        { slug: "gpt-6.1-sol", name: "Sol", isCustom: false, capabilities: {} },
        { slug: "gpt-6-astra", name: "Astra", isCustom: false, isDefault: true, capabilities: {} },
      ],
    },
  ];
  const settings: UnifiedSettings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    providerModelPreferences: { [codex]: { hiddenModels: ["gpt-6.1-sol"], modelOrder: [] } },
  };
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker
        thread={thread}
        runtime={null}
        model="gpt-6.1-sol"
        settings={settings}
        providers={codexProviders}
      />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  const draft = useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(environmentId, thread.id));
  expect(draft?.modelSelectionByProvider[codex]?.model).not.toBe("gpt-6-astra");
  for (const [call] of setModelSelection.mock.calls) {
    expect(call).not.toMatchObject({ input: { modelSelection: { model: "gpt-6-astra" } } });
  }
});

it("sends and clears only the verification command for the session's environment", async () => {
  using mutation = vi
    .spyOn(serverEnvironment.mutateFlywheel, "run")
    .mockReturnValue(Effect.succeed(null));
  const origin = EnvironmentId.make("verification-origin");
  const other = EnvironmentId.make("verification-other");
  const third = EnvironmentId.make("verification-third");
  const threadId = ThreadId.make("verification-command");
  const original = useFlywheelStore.getState();
  const send = async (id: EnvironmentId) => {
    original.setArmed(true);
    await prepareFlywheelSend({
      runtimeMode: "full-access",
      text: "Fix it",
      messageId: "start",
      environmentId: id,
      threadId,
      lead: stored,
      providerInstanceEntries: [],
    })!.commit();
  };
  try {
    updateFlywheelConfig(origin, (config) => ({ ...config, verificationCommand: "pnpm test" }));
    await send(other);
    expect(mutation.mock.lastCall?.[1]).toMatchObject({
      environmentId: other,
      input: { action: { type: "start", run: { config: { verificationCommand: "" } } } },
    });
    expect(flywheelConfigFor(origin).verificationCommand).toBe("pnpm test");

    updateFlywheelConfig(third, (config) => ({ ...config, verificationCommand: "pnpm lint" }));
    await send(origin);
    expect(mutation.mock.lastCall?.[1]).toMatchObject({
      environmentId: origin,
      input: { action: { type: "start", run: { config: { verificationCommand: "pnpm test" } } } },
    });
    expect(flywheelConfigFor(origin).verificationCommand).toBe("");
    expect(flywheelConfigFor(third).verificationCommand).toBe("pnpm lint");
  } finally {
    original.removeRun(flywheelThreadKey(origin, threadId));
    original.removeRun(flywheelThreadKey(other, threadId));
    original.setArmed(original.armed);
    useFlywheelStore.setState({ verificationCommands: original.verificationCommands });
  }
});

it("keeps a switched Flywheel lead until a paused user picks a model", async () => {
  const { setModelSelection } = setup();
  setModelSelection.mockResolvedValue(AsyncResult.success(undefined));
  const mutation = vi
    .spyOn(serverEnvironment.mutateFlywheel, "run")
    .mockReturnValue(Effect.succeed(null));
  const thread = cursorThread("flywheel-lead");
  appAtomRegistry.set(shellAtom(thread.id), thread);
  const key = flywheelThreadKey(environmentId, thread.id);
  const store = useFlywheelStore.getState();
  const current = () => useFlywheelStore.getState().runs[key]!;
  const switched = createModelSelection(ProviderInstanceId.make("codex"), "gpt-6.2-sol");
  try {
    store.setArmed(true);
    await prepareFlywheelSend({
      runtimeMode: "full-access",
      text: "Fix it",
      messageId: "start",
      environmentId,
      threadId: thread.id,
      lead: stored,
      providerInstanceEntries: [],
    })!.commit();
    store.updateRun(key, (run) => ({ ...run, lead: switched, handoffTo: stored }));
    const started = flywheelConfigFor(environmentId);
    receiveFlywheelPreferences(environmentId, {
      schemaVersion: 1,
      config: { ...started, balanceUsage: !started.balanceUsage },
      presets: [],
      updatedAt: 1,
    });
    await useFlywheelStore.persist.rehydrate();
    expect(current().config?.balanceUsage).toBe(started.balanceUsage);
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <Picker thread={thread} runtime={null} model="auto-smart" />
      </AppAtomRegistryProvider>,
    );
    const pick = page.getByRole("button", { name: "Pick the model" });
    await pick.click();
    store.updateRun(key, (run) => withStatus(run, "paused"));
    expect(current().lead).toEqual(switched);
    await pick.click();
    expect(resumeRunForWork(current())).toMatchObject({
      lead: { instanceId: cursor, model: "auto-smart" },
      handoffTo: null,
    });
  } finally {
    mutation.mockRestore();
    store.removeRun(key);
    store.setArmed(store.armed);
    useFlywheelStore.setState({ preferences: store.preferences });
  }
});

it("dismisses an outdated check, records activity and collapses the finished summary", async () => {
  const mutation = vi
    .spyOn(serverEnvironment.mutateFlywheel, "run")
    .mockReturnValue(Effect.succeed(null));
  const thread = cursorThread("flywheel-review");
  const key = flywheelThreadKey(environmentId, thread.id);
  const store = useFlywheelStore.getState();
  try {
    store.setArmed(true);
    await prepareFlywheelSend({
      runtimeMode: "full-access",
      text: "Review",
      messageId: "start",
      environmentId,
      threadId: thread.id,
      lead: stored,
      providerInstanceEntries: [],
    })!.commit();
    store.updateRun(key, (run) =>
      withStatus(
        { ...run, checks: [{ id: "test", name: "pnpm test", result: "stale" }] },
        "paused",
      ),
    );
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <FlywheelRunPanel environmentId={environmentId} threadId={thread.id} />
      </AppAtomRegistryProvider>,
    );
    await page.getByRole("button", { name: /Verification/ }).click();
    await page.getByRole("button", { name: "Dismiss pnpm test" }).click();
    await page.getByRole("button", { name: /Activity/ }).click();
    await expect.element(page.getByText("Check dismissed")).toBeVisible();
    store.updateRun(key, (run) =>
      withStatus(
        {
          ...run,
          summary: {
            completed: 1,
            subagents: 2,
            models: ["codex · gpt-6-summary"],
            checksPassed: 1,
            checksFailed: 0,
            pullRequests: [],
            quota: {},
          },
        },
        "ended",
      ),
    );
    await expect.element(page.getByText("gpt-6-summary", { exact: true })).not.toBeInTheDocument();
    await page.getByRole("button", { name: /Run summary/ }).click();
    await expect.element(page.getByText("gpt-6-summary", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /Run summary/ }).click();
    await expect.element(page.getByText("gpt-6-summary", { exact: true })).not.toBeInTheDocument();
  } finally {
    mutation.mockRestore();
    store.removeRun(key);
    store.setArmed(store.armed);
  }
});
