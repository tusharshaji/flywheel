import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as FlywheelOverlayWindow from "../window/FlywheelOverlayWindow.ts";
import * as IpcChannels from "./channels.ts";
import * as DesktopIpc from "./DesktopIpc.ts";

it.effect("limits widget IPC to its top frame and explicitly allowed methods", () =>
  Effect.gen(function* () {
    const mainFrame = {};
    const widgetFrame = {};
    const invoke = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    const sync = new Map<string, DesktopIpc.DesktopIpcSyncListener>();
    const ipc = yield* DesktopIpc.DesktopIpc.pipe(
      Effect.provide(
        DesktopIpc.layer({
          removeHandler: (channel) => void invoke.delete(channel),
          handle: (channel, listener) => void invoke.set(channel, listener),
          removeAllListeners: (channel) => void sync.delete(channel),
          on: (channel, listener) => void sync.set(channel, listener),
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ElectronWindow.ElectronWindow, {
                main: Effect.succeedSome({
                  webContents: { id: 1, mainFrame },
                } as unknown as Electron.BrowserWindow),
              }),
              Layer.mock(FlywheelOverlayWindow.FlywheelOverlayWindow, {
                window: Effect.succeedSome({
                  webContents: { id: 3, mainFrame: widgetFrame },
                } as unknown as Electron.BrowserWindow),
              }),
            ),
          ),
        ),
      ),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: IpcChannels.SET_SERVER_EXPOSURE_MODE_CHANNEL,
        payload: Schema.Void,
        result: Schema.String,
        handler: () => Effect.succeed("secret"),
      }),
    );
    yield* ipc.handleSync({ channel: "token-sync", handler: () => Effect.succeed("secret") });
    yield* ipc.handle({
      channel: IpcChannels.GET_LOCAL_ENVIRONMENT_BEARER_TOKEN_CHANNEL,
      handler: () => Effect.succeed("local"),
    });
    const wheelOnly = [
      IpcChannels.FLYWHEEL_WIDGET_SHOW_CONTEXT_MENU_CHANNEL,
      IpcChannels.FLYWHEEL_WIDGET_BEGIN_DRAG_CHANNEL,
      IpcChannels.FLYWHEEL_WIDGET_END_DRAG_CHANNEL,
    ];
    for (const channel of wheelOnly) {
      yield* ipc.handle({ channel, handler: () => Effect.succeed("allowed") });
    }
    yield* ipc.handleSync({
      channel: IpcChannels.GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL,
      handler: () => Effect.succeed("bootstrap"),
    });

    const senders = {
      app: { sender: { id: 1 }, senderFrame: mainFrame },
      appSubframe: { sender: { id: 1 }, senderFrame: {} },
      widget: { sender: { id: 3 }, senderFrame: widgetFrame },
      widgetSubframe: { sender: { id: 3 }, senderFrame: {} },
      previewGuest: { sender: { id: 2 }, senderFrame: {} },
    };
    const results: Record<string, unknown> = {};
    for (const [name, sender] of Object.entries(senders)) {
      const event = { ...sender, returnValue: "unset" as unknown };
      sync.get("token-sync")!(event);
      const local = { ...sender, returnValue: "unset" as unknown };
      sync.get(IpcChannels.GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL)!(local);
      const call = (channel: string) =>
        Effect.promise(() =>
          Promise.resolve(invoke.get(channel)!(sender, undefined)).catch(() => "rejected"),
        );
      for (const channel of wheelOnly) {
        assert.equal(
          yield* call(channel),
          name === "widget" ? "allowed" : "rejected",
          name + " " + channel,
        );
      }
      results[name] = [
        yield* call(IpcChannels.SET_SERVER_EXPOSURE_MODE_CHANNEL),
        event.returnValue,
        yield* call(IpcChannels.GET_LOCAL_ENVIRONMENT_BEARER_TOKEN_CHANNEL),
        local.returnValue,
      ];
    }
    assert.deepEqual(results, {
      app: ["secret", "secret", "local", "bootstrap"],
      appSubframe: ["rejected", undefined, "rejected", undefined],
      widget: ["rejected", undefined, "local", "bootstrap"],
      widgetSubframe: ["rejected", undefined, "rejected", undefined],
      previewGuest: ["rejected", undefined, "rejected", undefined],
    });
  }),
);
