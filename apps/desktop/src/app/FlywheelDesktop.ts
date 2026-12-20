import { promptLinkDeepLink } from "@t3tools/shared/promptLinks";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Electron from "electron";
import { msg } from "gt-i18n";

import * as ElectronApp from "../electron/ElectronApp.ts";
import { getDesktopScheme } from "../electron/ElectronProtocol.ts";
import * as ElectronTray from "../electron/ElectronTray.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as FlywheelOverlayWindow from "../window/FlywheelOverlayWindow.ts";
import * as DesktopAssets from "./DesktopAssets.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";
import {
  diffFlywheelNotifications,
  EMPTY_FLYWHEEL_MARKER,
  FLYWHEEL_MARKER_FILE,
  parseFlywheelDesktopMarker,
  type FlywheelMarker,
  type FlywheelNotification,
} from "./FlywheelMarker.ts";

// The watcher can miss events (network drives, a sleeping laptop); a slow re-read catches up.
const MARKER_RESCAN = "15 seconds";
const MARKER_DEBOUNCE = "200 millis";
// Let Electron finish tearing a closed window down before asking which windows remain.
const WINDOW_SETTLE = "50 millis";

const { logWarning } = makeComponentLogger("flywheel-desktop");

const Placement = Schema.Struct({
  horizontal: Schema.Literals(["left", "right"]),
  vertical: Schema.Literals(["top", "bottom"]),
  offsetX: Schema.Number,
  offsetY: Schema.Number,
});
const DEFAULT_PLACEMENT = {
  horizontal: "right",
  vertical: "bottom",
  offsetX: 0,
  offsetY: 0,
} as const;
const ThreadTarget = Schema.Struct({
  environmentId: Schema.NonEmptyString,
  threadId: Schema.NonEmptyString,
});

const NOTIFICATION_TITLES = {
  finished: msg("Flywheel finished"),
  needsYou: msg("Flywheel needs you"),
  approveLead: msg("Approve lead switch"),
  acceptanceReady: msg("Acceptance ready"),
} as const;

function notificationBody(notification: FlywheelNotification): string {
  const { objective, statusDetail } = notification.session;
  const text = (notification.kind === "needsYou" && statusDetail) || objective || statusDetail;
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

/**
 * Follows the server's Flywheel marker for the desktop shell: the floating wheel, the tray icon,
 * native notifications, and the wheel's IPC.
 */
export class FlywheelDesktop extends Context.Service<
  FlywheelDesktop,
  { readonly start: Effect.Effect<void, never, Scope.Scope> }
>()("@t3tools/desktop/app/FlywheelDesktop") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const tray = yield* ElectronTray.ElectronTray;
  const assets = yield* DesktopAssets.DesktopAssets;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
  const desktopState = yield* DesktopState.DesktopState;
  const ipc = yield* DesktopIpc.DesktopIpc;
  const overlay = yield* FlywheelOverlayWindow.FlywheelOverlayWindow;
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);
  const markerPath = environment.path.join(environment.stateDir, FLYWHEEL_MARKER_FILE);
  const markerRef = yield* Ref.make<FlywheelMarker>(EMPTY_FLYWHEEL_MARKER);
  // Kept alive until clicked or closed; a collected Notification drops its click handler.
  const shownNotifications = new Set<Electron.Notification>();
  // The updater's quit destroys windows without marking the app as quitting.
  let quittingForUpdate = false;
  const stopping = Ref.get(desktopState.quitting).pipe(
    Effect.map((quitting) => quitting || quittingForUpdate),
  );

  const openThread = Effect.fn("FlywheelDesktop.openThread")(function* (target: {
    readonly environmentId: string;
    readonly threadId: string;
  }) {
    const link = promptLinkDeepLink(
      `/${encodeURIComponent(target.environmentId)}/${encodeURIComponent(target.threadId)}`,
      getDesktopScheme(environment.isDevelopment),
    );
    yield* webLinks.receive(link);
  });

  const isWidgetSender = (event: DesktopIpc.DesktopIpcInvokeEvent | undefined) =>
    overlay.window.pipe(
      Effect.map(
        (wheel) => Option.isSome(wheel) && wheel.value.webContents.id === event?.sender.id,
      ),
    );

  const openApp = desktopWindow.revealOrCreateMain.pipe(
    Effect.asVoid,
    Effect.catch((error) => logWarning("could not open the main window", { error })),
  );

  // The wheel's renderer when it is up, else the app's; one is enough to pause each session once.
  const pauseAllTarget = Effect.gen(function* () {
    const wheel = yield* overlay.window;
    if (Option.isSome(wheel)) return wheel;
    return yield* electronWindow.main;
  });

  const pauseAll = Effect.gen(function* () {
    const target = yield* pauseAllTarget;
    if (Option.isSome(target) && !target.value.isDestroyed()) {
      target.value.webContents.send(IpcChannels.FLYWHEEL_PAUSE_ALL_CHANNEL);
    }
  });

  const openAppItem = () => ({ label: m(msg("Open Flywheel")), click: () => runFork(openApp) });
  const pauseAllItem = () => ({
    label: m(msg("Pause all sessions")),
    click: () => runFork(pauseAll),
  });
  const setWidgetEnabled = (enabled: boolean): Effect.Effect<void> =>
    overlay.setEnabled(enabled).pipe(Effect.andThen(syncTray));
  const widgetVisibilityItem = (visible: boolean) => ({
    label: visible ? m(msg("Hide floating wheel")) : m(msg("Show floating wheel")),
    click: () => runFork(setWidgetEnabled(!visible)),
  });

  let trayPausable: boolean | undefined;
  const syncTray = Effect.gen(function* () {
    trayPausable = Option.isSome(yield* pauseAllTarget);
    const marker = yield* Ref.get(markerRef);
    const hasMainWindow = Option.isSome(yield* electronWindow.currentMainOrFirst);
    if (marker.sessions.length === 0 && (hasMainWindow || !marker.keepAlive)) {
      yield* tray.hide;
      return;
    }
    const icons = yield* assets.iconPaths;
    const iconPath = Option.getOrUndefined(
      environment.platform === "win32" ? icons.ico : Option.orElse(icons.png, () => icons.ico),
    );
    if (iconPath === undefined) return;
    const widgetEnabled = yield* overlay.enabled;
    const anyRunning = marker.sessions.some((session) => session.status === "running");
    const canPause = anyRunning && Option.isSome(yield* pauseAllTarget);
    const menu: Electron.MenuItemConstructorOptions[] = [
      openAppItem(),
      widgetVisibilityItem(widgetEnabled),
      ...(canPause ? [pauseAllItem()] : []),
      { type: "separator" },
      { label: m(msg("Quit Flywheel")), click: () => runFork(electronApp.quit) },
    ];
    yield* tray
      .show({
        iconPath,
        tooltip: environment.displayName,
        menu,
        onClick: () => runFork(openApp),
      })
      .pipe(Effect.catch((error) => logWarning("could not update the tray icon", { error })));
  });

  const notify = Effect.fn("FlywheelDesktop.notify")(function* (
    notifications: ReadonlyArray<FlywheelNotification>,
  ) {
    if (notifications.length === 0 || !Electron.Notification.isSupported()) return;
    const main = yield* electronWindow.main;
    if (Option.isSome(main) && !main.value.isDestroyed() && main.value.isFocused()) return;
    for (const notification of notifications) {
      const shown = new Electron.Notification({
        title: m(NOTIFICATION_TITLES[notification.kind]),
        body: notificationBody(notification),
      });
      const release = () => shownNotifications.delete(shown);
      shown.on("click", () => {
        release();
        runFork(openThread(notification.session));
      });
      shown.on("close", release);
      shownNotifications.add(shown);
      shown.show();
    }
  });

  const apply = Effect.fn("FlywheelDesktop.apply")(function* (
    next: FlywheelMarker,
    options: { readonly baseline: boolean },
  ) {
    if (yield* stopping) return;
    const previous = yield* Ref.getAndSet(markerRef, next);
    yield* overlay.sync(next);
    yield* syncTray;
    if (!options.baseline) yield* notify(diffFlywheelNotifications(previous, next));
  });

  // A missing file means no live session; an unreadable one is mid-write and changes nothing.
  // Unchanged content is skipped, so the periodic re-read costs one small file read.
  let lastText: string | null | undefined;
  const readMarker = fileSystem.readFileString(markerPath).pipe(
    Effect.catch((error) => Effect.succeed(error.reason._tag === "NotFound" ? null : undefined)),
    Effect.map((text) => {
      if (text === undefined || text === lastText) return Option.none<FlywheelMarker>();
      const marker = text === null ? EMPTY_FLYWHEEL_MARKER : parseFlywheelDesktopMarker(text);
      if (marker !== null) lastText = text;
      return Option.fromNullishOr(marker);
    }),
  );

  const refresh = Effect.gen(function* () {
    const baseline = lastText === undefined;
    const marker = yield* readMarker;
    if (Option.isSome(marker)) return yield* apply(marker.value, { baseline });
    if (baseline || (yield* stopping)) return;
    // Unchanged content still recreates a wheel whose load failed or crashed, and offers
    // Pause all once a freshly created wheel has finished loading.
    yield* overlay.sync(yield* Ref.get(markerRef));
    if (Option.isSome(yield* pauseAllTarget) !== trayPausable) yield* syncTray;
  });

  const resync = Effect.fn("FlywheelDesktop.resync")(function* (window: Electron.BrowserWindow) {
    // Electron emits browser-window-created before create() can mark a window as auxiliary.
    yield* Effect.sleep(WINDOW_SETTLE);
    if ((yield* electronWindow.isAuxiliary(window)) || (yield* stopping)) return;
    yield* overlay.sync(yield* Ref.get(markerRef));
    yield* syncTray;
  });

  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: IpcChannels.FLYWHEEL_WIDGET_GET_ENABLED_CHANNEL,
      payload: Schema.Void,
      result: Schema.Boolean,
      handler: () => overlay.enabled,
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: IpcChannels.FLYWHEEL_WIDGET_SET_ENABLED_CHANNEL,
      payload: Schema.Boolean,
      result: Schema.Void,
      handler: setWidgetEnabled,
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: IpcChannels.FLYWHEEL_WIDGET_PLACE_CHANNEL,
      payload: Schema.Void,
      result: Placement,
      handler: (_, event) =>
        isWidgetSender(event).pipe(
          Effect.flatMap((fromWidget) =>
            fromWidget ? overlay.place : Effect.succeed(DEFAULT_PLACEMENT),
          ),
        ),
    }),
  );
  const widgetOnly =
    <A>(effect: (input: A) => Effect.Effect<void>) =>
    (input: A, event?: DesktopIpc.DesktopIpcInvokeEvent) =>
      isWidgetSender(event).pipe(
        Effect.flatMap((fromWidget) => (fromWidget ? effect(input) : Effect.void)),
      );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: IpcChannels.FLYWHEEL_WIDGET_SET_EXPANDED_CHANNEL,
      payload: Schema.Boolean,
      result: Schema.Void,
      handler: widgetOnly(overlay.setExpanded),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: IpcChannels.FLYWHEEL_WIDGET_BEGIN_DRAG_CHANNEL,
      payload: Schema.Void,
      result: Schema.Void,
      handler: widgetOnly(() => overlay.beginDrag),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: IpcChannels.FLYWHEEL_WIDGET_END_DRAG_CHANNEL,
      payload: Schema.Boolean,
      result: Schema.Literals(["click", "landed", "cancelled"]),
      handler: (reducedMotion, event) =>
        isWidgetSender(event).pipe(
          Effect.flatMap((allowed) =>
            allowed ? overlay.endDrag(reducedMotion) : Effect.succeed("cancelled" as const),
          ),
        ),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: IpcChannels.FLYWHEEL_WIDGET_OPEN_THREAD_CHANNEL,
      payload: ThreadTarget,
      result: Schema.Void,
      handler: widgetOnly(openThread),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: IpcChannels.FLYWHEEL_WIDGET_OPEN_APP_CHANNEL,
      payload: Schema.Void,
      result: Schema.Void,
      handler: widgetOnly(() => openApp),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: IpcChannels.FLYWHEEL_WIDGET_SHOW_CONTEXT_MENU_CHANNEL,
      payload: Schema.Void,
      result: Schema.Void,
      handler: Effect.fn("FlywheelDesktop.showContextMenu")(function* (_, event) {
        const wheel = yield* overlay.window;
        if (Option.isNone(wheel) || wheel.value.webContents.id !== event?.sender.id) return;
        const marker = yield* Ref.get(markerRef);
        const anyRunning = marker.sessions.some((session) => session.status === "running");
        Electron.Menu.buildFromTemplate([
          openAppItem(),
          ...(anyRunning ? [pauseAllItem()] : []),
          { type: "separator" },
          widgetVisibilityItem(true),
        ]).popup({ window: wheel.value, sourceType: "mouse" });
      }),
    }),
  );

  const start = Effect.forkScoped(
    Effect.gen(function* () {
      yield* electronApp.onBeforeQuitForUpdate(() => {
        quittingForUpdate = true;
      });
      // Opening or closing the main window changes whether the wheel and tray may stay up.
      yield* electronApp.on(
        "browser-window-created",
        (_event: unknown, window: Electron.BrowserWindow) => {
          runFork(resync(window));
          window.once("closed", () => runFork(resync(window)));
        },
      );
      yield* refresh;
      const changes = fileSystem.watch(environment.stateDir).pipe(
        Stream.filter((event) => environment.path.basename(event.path) === FLYWHEEL_MARKER_FILE),
        Stream.catch(() => Stream.empty),
      );
      yield* Stream.merge(changes, Stream.fromSchedule(Schedule.spaced(MARKER_RESCAN))).pipe(
        Stream.debounce(MARKER_DEBOUNCE),
        Stream.runForEach(() => refresh),
      );
    }).pipe(
      Effect.catchCause((cause) => logWarning("flywheel desktop watcher stopped", { cause })),
    ),
    { startImmediately: true },
  ).pipe(Effect.asVoid);
  return FlywheelDesktop.of({ start });
});

export const layer = Layer.effect(FlywheelDesktop, make);
