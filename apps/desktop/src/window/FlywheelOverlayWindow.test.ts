import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import type * as Electron from "electron";
import { vi } from "vite-plus/test";

import * as DesktopCustomFrontend from "../app/DesktopCustomFrontend.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import type { FlywheelMarker } from "../app/FlywheelMarker.ts";
import * as ElectronScreen from "../electron/ElectronScreen.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { FLYWHEEL_WIDGET_PLACEMENT_CHANNEL } from "../ipc/channels.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as FlywheelOverlayWindow from "./FlywheelOverlayWindow.ts";

const WORK_AREA = { x: 0, y: 0, width: 1600, height: 1000 };

function single<T>(items: ReadonlyArray<T>): T {
  assert.equal(items.length, 1);
  const [item] = items;
  if (item === undefined) throw new Error("expected one item");
  return item;
}

const ACTIVE: FlywheelMarker = {
  keepAlive: true,
  ended: [],
  sessions: [
    {
      environmentId: "env",
      threadId: "thread",
      status: "running",
      quotaWait: false,
      awaitingAcceptance: false,
      blocked: false,
      iteration: 2,
      maxIterations: 0,
      objective: "Ship it",
      statusDetail: null,
      updatedAt: 1,
    },
  ],
};
const DONE: FlywheelMarker = { keepAlive: false, sessions: [], ended: [] };

function makeFakeWindow(options: Electron.BrowserWindowConstructorOptions) {
  let bounds = {
    x: options.x ?? 0,
    y: options.y ?? 0,
    width: options.width ?? 0,
    height: options.height ?? 0,
  };
  let destroyed = false;
  let onClosed: (() => void) | undefined;
  const mainFrame = { url: "" };
  const window = {
    setPosition: vi.fn((x: number, y: number) => {
      bounds = { ...bounds, x, y };
    }),
    setBounds: vi.fn((next: typeof bounds) => {
      bounds = next;
    }),
    getBounds: vi.fn(() => bounds),
    setAlwaysOnTop: vi.fn(),
    showInactive: vi.fn(),
    focus: vi.fn(),
    once: (event: string, listener: () => void) => {
      if (event === "closed") onClosed = listener;
    },
    loadURL: vi.fn((url: string) => {
      mainFrame.url = url;
      return Promise.resolve();
    }),
    isDestroyed: vi.fn(() => destroyed),
    destroy: vi.fn(() => {
      destroyed = true;
      onClosed?.();
    }),
    webContents: { id: 7, mainFrame, on: vi.fn(), send: vi.fn(), setWindowOpenHandler: vi.fn() },
  };
  return window;
}

function layerTest(input: {
  readonly settings?: Partial<DesktopAppSettings.DesktopSettings>;
  readonly hasMainWindow?: boolean;
  readonly firstLoad?: Promise<void>;
}) {
  const displays = new Set<() => void>();
  const frontend = {
    source: undefined as DesktopCustomFrontend.CustomFrontendSource | undefined,
    changed: () => {},
  };
  const display = { area: WORK_AREA, scale: 1, cursor: { x: 0, y: 0 } };
  const created: Array<{
    readonly options: Electron.BrowserWindowConstructorOptions;
    readonly behavior: Parameters<ElectronWindow.ElectronWindow["Service"]["create"]>[1];
    readonly window: ReturnType<typeof makeFakeWindow>;
  }> = [];
  const layer = FlywheelOverlayWindow.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(DesktopCustomFrontend.DesktopCustomFrontend, {
          start: Effect.void,
          choose: () => Effect.die("unexpected frontend selection"),
          restore: Effect.void,
          current: () => frontend.source,
          onChange: (listener) =>
            Effect.sync(() => {
              frontend.changed = listener;
            }),
        }),
        Layer.succeed(ElectronWindow.ElectronWindow, {
          create: (options, behavior) =>
            Effect.sync(() => {
              const window = makeFakeWindow(options);
              if (!created.length && input.firstLoad)
                window.loadURL.mockReturnValueOnce(input.firstLoad);
              created.push({ options, behavior, window });
              return window as unknown as Electron.BrowserWindow;
            }),
          main: Effect.succeedNone,
          isAuxiliary: () => Effect.succeed(false),
          currentMainOrFirst: Effect.succeed(
            input.hasMainWindow === false
              ? Option.none()
              : Option.some({} as unknown as Electron.BrowserWindow),
          ),
          focusedMainOrFirst: Effect.succeedNone,
          setMain: () => Effect.void,
          clearMain: () => Effect.void,
          prepareReveal: () => Effect.succeed(false),
          reveal: () => Effect.void,
          sendAll: () => Effect.void,
          destroyAll: Effect.void,
          syncAllAppearance: () => Effect.void,
        }),
        Layer.succeed(ElectronScreen.ElectronScreen, {
          cursor: Effect.sync(() => display.cursor),
          scaleFactor: () => display.scale,
          workAreaMatching: () => Effect.succeed(display.area),
          primaryWorkArea: Effect.succeed(WORK_AREA),
          onDisplaysChanged: (listener) =>
            Effect.sync(() => {
              displays.add(listener);
              return () => displays.delete(listener);
            }),
        }),
        DesktopAppSettings.layerTest({
          ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
          ...input.settings,
        }),
        DesktopState.layer,
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          displayName: "Flywheel",
          platform: "win32",
          preloadPath: "/app/preload.cjs",
          isDevelopment: false,
        } as DesktopEnvironment.DesktopEnvironment["Service"]),
      ),
    ),
  );
  return { created, layer, displays, display, frontend };
}

describe("FlywheelOverlayWindow geometry", () => {
  it("clamps a saved position into the work area", () => {
    assert.deepEqual(FlywheelOverlayWindow.clampToWorkArea({ x: 5000, y: -40 }, WORK_AREA), {
      x: 1600 - FlywheelOverlayWindow.WHEEL_WINDOW_SIZE,
      y: 0,
    });
  });

  it("snaps to the nearest inset edge, with extra reach at corners", () => {
    assert.deepEqual(FlywheelOverlayWindow.snapToEdges({ x: 1540, y: 500 }, WORK_AREA), {
      x: 1600 - FlywheelOverlayWindow.WHEEL_WINDOW_SIZE - 16,
      y: 500,
    });
    assert.deepEqual(FlywheelOverlayWindow.snapToEdges({ x: 700, y: 500 }, WORK_AREA), {
      x: 700,
      y: 920,
    });
    assert.deepEqual(FlywheelOverlayWindow.snapToEdges({ x: 88, y: 52 }, WORK_AREA), {
      x: 16,
      y: 16,
    });
    assert.deepEqual(
      FlywheelOverlayWindow.snapToEdges(
        { x: -600, y: 400 },
        { ...WORK_AREA, x: -1600 },
        { x: -8000, y: 4200 },
      ),
      { x: -1584, y: 920 },
    );
  });

  it("opens the card inward and upward from a wheel parked bottom-right", () => {
    const wheel = { x: 1600 - FlywheelOverlayWindow.WHEEL_WINDOW_SIZE, y: 880 };
    const { bounds, placement } = FlywheelOverlayWindow.expandedLayout(wheel, WORK_AREA);
    const { width, height } = FlywheelOverlayWindow.EXPANDED_WINDOW_SIZE;
    const size = FlywheelOverlayWindow.WHEEL_WINDOW_SIZE;
    assert.deepEqual(bounds, { x: wheel.x + size - width, y: 880 + size - height, width, height });
    assert.deepEqual(placement, {
      horizontal: "right",
      vertical: "bottom",
      offsetX: 0,
      offsetY: 0,
    });
  });
});

describe("FlywheelOverlayWindow", () => {
  it.effect("shows a non-main wheel for live sessions and retires it after the check", () => {
    const { created, layer } = layerTest({});
    return Effect.gen(function* () {
      const overlay = yield* FlywheelOverlayWindow.FlywheelOverlayWindow;
      yield* overlay.sync(ACTIVE);
      yield* overlay.sync(ACTIVE);
      const { behavior, options, window } = single(created);
      assert.deepEqual(behavior, { auxiliary: true });
      assert.include(options, { transparent: true, frame: false, skipTaskbar: true });
      assert.isTrue(
        window.loadURL.mock.calls.some(([url]) => url === "flywheel://app/#/flywheel-widget"),
      );

      yield* overlay.sync(DONE);
      assert.isFalse(window.destroy.mock.calls.length > 0);
      yield* overlay.sync(ACTIVE);
      yield* TestClock.adjust("1500 millis");
      assert.isFalse(window.isDestroyed());
      yield* overlay.sync(DONE);
      yield* TestClock.adjust("1500 millis");
      assert.equal(window.destroy.mock.calls.length, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "revokes a navigated or replaced frontend and detaches displays on external close",
    () => {
      const { created, layer, frontend, displays } = layerTest({});
      return Effect.gen(function* () {
        const overlay = yield* FlywheelOverlayWindow.FlywheelOverlayWindow;
        frontend.source = { assetDirectory: "/custom" };
        yield* overlay.sync(ACTIVE);
        const { window } = single(created);
        assert.isTrue(Option.isSome(yield* overlay.window));
        window.webContents.mainFrame.url = "https://other.example/#/flywheel-widget";
        assert.isTrue(Option.isNone(yield* overlay.window));
        window.webContents.mainFrame.url = "flywheel://app/#/flywheel-widget";
        frontend.source = undefined;
        assert.isTrue(Option.isNone(yield* overlay.window));
        frontend.changed();
        assert.isTrue(window.isDestroyed());
        assert.equal(created.length, 2);
        assert.equal(displays.size, 1);
        Option.getOrThrow(yield* overlay.window).destroy();
        assert.equal(displays.size, 0);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("discards a failed load so the next marker can create a working widget", () => {
    const load = Promise.withResolvers<void>();
    const { created, layer, displays } = layerTest({ firstLoad: load.promise });
    return Effect.gen(function* () {
      const overlay = yield* FlywheelOverlayWindow.FlywheelOverlayWindow;
      yield* overlay.sync(ACTIVE);
      load.reject(new Error("failed load"));
      yield* Effect.promise(() => load.promise.catch(() => undefined));
      assert.isTrue(single(created).window.isDestroyed());
      assert.equal(displays.size, 0);
      yield* overlay.sync(ACTIVE);
      assert.equal(created.length, 2);
      assert.isTrue(Option.isSome(yield* overlay.window));
    }).pipe(Effect.provide(layer));
  });

  it.effect("never creates the wheel while it is turned off, and hides it when turned off", () => {
    const disabled = layerTest({ settings: { flywheelWidgetEnabled: false } });
    const enabled = layerTest({});
    return Effect.gen(function* () {
      yield* Effect.gen(function* () {
        yield* (yield* FlywheelOverlayWindow.FlywheelOverlayWindow).sync(ACTIVE);
        assert.equal(disabled.created.length, 0);
      }).pipe(Effect.provide(disabled.layer));
      yield* Effect.gen(function* () {
        const overlay = yield* FlywheelOverlayWindow.FlywheelOverlayWindow;
        yield* overlay.sync(ACTIVE);
        yield* overlay.setEnabled(false);
        assert.equal(enabled.created[0]?.window.destroy.mock.calls.length, 1);
        yield* overlay.setEnabled(true);
        assert.equal(enabled.created.length, 2);
      }).pipe(Effect.provide(enabled.layer));
    });
  });

  it.effect("stays away without a main window unless the server keeps the app alive", () => {
    const { created, layer } = layerTest({ hasMainWindow: false });
    return Effect.gen(function* () {
      const overlay = yield* FlywheelOverlayWindow.FlywheelOverlayWindow;
      yield* overlay.sync({ ...ACTIVE, keepAlive: false });
      assert.equal(created.length, 0);
      yield* overlay.sync(ACTIVE);
      assert.equal(created.length, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "tracks the native cursor, resizes only on scale changes and cancels a throw on re-grab",
    () => {
      const { created, layer, display } = layerTest({
        settings: { flywheelWidgetPosition: { x: 500, y: 500 } },
      });
      return Effect.gen(function* () {
        const overlay = yield* FlywheelOverlayWindow.FlywheelOverlayWindow;
        yield* overlay.sync(ACTIVE);
        const { window } = single(created);
        yield* overlay.beginDrag;
        display.cursor = { x: 120, y: -90 };
        yield* TestClock.adjust(24);
        assert.deepEqual(window.setPosition.mock.lastCall, [620, 410]);
        assert.equal(window.setBounds.mock.calls.length, 0);
        display.scale = 1.5;
        display.cursor = { x: 240, y: -180 };
        yield* TestClock.adjust(24);
        assert.equal(window.setBounds.mock.calls.length, 1);
        const settling = yield* overlay.endDrag(false).pipe(Effect.forkChild);
        yield* TestClock.adjust(48);
        const grabbed = window.getBounds();
        assert.isAbove(grabbed.x, 740);
        assert.isBelow(grabbed.x, 1520);
        assert.isAbove(window.setBounds.mock.calls.length, 1);
        assert.deepEqual(window.setPosition.mock.lastCall, [620, 410]);
        yield* overlay.beginDrag;
        yield* TestClock.adjust(100);
        assert.equal(yield* Fiber.join(settling), "cancelled");
        assert.deepEqual(window.getBounds(), grabbed);
        assert.equal(yield* overlay.endDrag(true), "click");
        yield* overlay.beginDrag;
        display.cursor = { x: 250, y: -160 };
        yield* TestClock.adjust(100);
        assert.equal(yield* overlay.endDrag(true), "landed");
        assert.equal(window.getBounds().y, 16);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("settles and saves the projected corner, but expanding freezes a new flight", () => {
    const { created, layer, display } = layerTest({
      settings: { flywheelWidgetPosition: { x: 500, y: 500 } },
    });
    return Effect.gen(function* () {
      const overlay = yield* FlywheelOverlayWindow.FlywheelOverlayWindow;
      yield* overlay.sync(ACTIVE);
      const { window } = single(created);
      yield* overlay.beginDrag;
      display.cursor = { x: 320, y: -180 };
      yield* TestClock.adjust(48);
      const flight = yield* overlay.endDrag(false).pipe(Effect.forkChild);
      yield* TestClock.adjust(700);
      assert.equal(yield* Fiber.join(flight), "landed");
      assert.include(window.getBounds(), { x: 1520, y: 16 });
      assert.isAbove(window.setPosition.mock.calls.length, 4);
      yield* overlay.setEnabled(false);
      yield* overlay.setEnabled(true);
      const reopened = created[1]!.window;
      assert.include(reopened.getBounds(), { x: 1520, y: 16 });
      yield* overlay.beginDrag;
      display.cursor = { x: 40, y: 100 };
      yield* TestClock.adjust(48);
      const interrupted = yield* overlay.endDrag(false).pipe(Effect.forkChild);
      yield* TestClock.adjust(36);
      const at = reopened.getBounds();
      yield* overlay.place;
      yield* overlay.setExpanded(true);
      yield* TestClock.adjust(700);
      assert.equal(yield* Fiber.join(interrupted), "cancelled");
      assert.deepEqual(
        reopened.getBounds(),
        FlywheelOverlayWindow.expandedLayout(at, WORK_AREA).bounds,
      );
      yield* overlay.setExpanded(false);
      assert.deepEqual(reopened.getBounds(), at);
      yield* overlay.setEnabled(false);
      yield* overlay.setEnabled(true);
      assert.deepEqual(created[2]!.window.getBounds(), at);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "stops tracking and keeps the clamped position when a display changes during a drag",
    () => {
      const { created, layer, displays, display } = layerTest({
        settings: { flywheelWidgetPosition: { x: 600, y: 450 } },
      });
      return Effect.gen(function* () {
        const overlay = yield* FlywheelOverlayWindow.FlywheelOverlayWindow;
        yield* overlay.sync(ACTIVE);
        const { window } = single(created);
        yield* overlay.beginDrag;
        display.cursor = { x: 400, y: 80 };
        yield* TestClock.adjust(24);
        display.area = { ...WORK_AREA, width: 900 };
        single([...displays])();
        display.cursor = { x: 60, y: 40 };
        yield* TestClock.adjust(60);
        assert.equal(yield* overlay.endDrag(false), "cancelled");
        assert.include(window.getBounds(), {
          x: 900 - FlywheelOverlayWindow.WHEEL_WINDOW_SIZE,
          y: 530,
        });
        display.area = WORK_AREA;
        yield* overlay.setEnabled(false);
        yield* overlay.setEnabled(true);
        assert.deepEqual(created[1]!.window.getBounds(), window.getBounds());
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("restores a clamped position and resizes once per expand and collapse", () => {
    const { created, layer, displays, display } = layerTest({
      settings: { flywheelWidgetPosition: { x: 9000, y: 900 } },
    });
    return Effect.gen(function* () {
      const overlay = yield* FlywheelOverlayWindow.FlywheelOverlayWindow;
      yield* overlay.sync(ACTIVE);
      const { options, window } = single(created);
      const size = FlywheelOverlayWindow.WHEEL_WINDOW_SIZE;
      assert.include(options, { x: 1600 - size, y: 900, width: size, height: size });
      window.setBounds.mockClear();

      assert.deepEqual(yield* overlay.place, {
        horizontal: "right",
        vertical: "bottom",
        offsetX: 0,
        offsetY: 0,
      });
      yield* overlay.setExpanded(true);
      yield* overlay.setExpanded(true);
      assert.equal(window.setBounds.mock.calls.length, 1);
      assert.deepEqual(window.setBounds.mock.calls[0]?.[0], {
        ...FlywheelOverlayWindow.expandedLayout({ x: 1600 - size, y: 900 }, WORK_AREA).bounds,
      });
      display.area = { ...WORK_AREA, width: 1200, height: 800 };
      single([...displays])();
      const wheel = { x: 1200 - size, y: 800 - size };
      const updated = FlywheelOverlayWindow.expandedLayout(wheel, display.area);
      assert.deepEqual(window.getBounds(), updated.bounds);
      assert.deepEqual(window.webContents.send.mock.lastCall, [
        FLYWHEEL_WIDGET_PLACEMENT_CHANNEL,
        updated.placement,
      ]);
      yield* overlay.setExpanded(false);
      assert.equal(window.setBounds.mock.calls.length, 3);
      assert.deepEqual(window.setBounds.mock.calls[2]?.[0], {
        ...wheel,
        width: size,
        height: size,
      });
    }).pipe(Effect.provide(layer));
  });
});
