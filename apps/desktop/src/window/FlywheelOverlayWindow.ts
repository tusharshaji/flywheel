import type { DesktopFlywheelWidgetPlacement } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import type * as Electron from "electron";

import * as DesktopCustomFrontend from "../app/DesktopCustomFrontend.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import { EMPTY_FLYWHEEL_MARKER, type FlywheelMarker } from "../app/FlywheelMarker.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronScreen from "../electron/ElectronScreen.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import {
  FLYWHEEL_WIDGET_COMPLETED_CHANNEL,
  FLYWHEEL_WIDGET_PLACEMENT_CHANNEL,
} from "../ipc/channels.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";

/** The wheel's window; the 44px pill sits inside it with room for its ring. */
export const WHEEL_WINDOW_SIZE = 64;
export const EXPANDED_WINDOW_SIZE = { width: 304, height: 392 } as const;
const FLYWHEEL_WIDGET_PATH = "/flywheel-widget";
const EDGE_INSET = 16;
const CORNER_REACH = 80;
const FRAME_MS = 12;
const VELOCITY_WINDOW_MS = 75;
// Long enough to read the green check before the wheel goes away.
const COMPLETION_HOLD = "1500 millis";

type Point = { readonly x: number; readonly y: number };
type Rect = ElectronScreen.ElectronScreenRect;

const clamp = (value: number, min: number, max: number) =>
  Math.round(Math.min(Math.max(value, min), Math.max(min, max)));

function wheelBounds(position: Point): Rect {
  return { x: position.x, y: position.y, width: WHEEL_WINDOW_SIZE, height: WHEEL_WINDOW_SIZE };
}

export function clampToWorkArea(position: Point, workArea: Rect): Point {
  return {
    x: clamp(position.x, workArea.x, workArea.x + workArea.width - WHEEL_WINDOW_SIZE),
    y: clamp(position.y, workArea.y, workArea.y + workArea.height - WHEEL_WINDOW_SIZE),
  };
}

export function snapToEdges(
  position: Point,
  workArea: Rect,
  velocity: Point = { x: 0, y: 0 },
): Point {
  const width = Math.max(0, workArea.width - WHEEL_WINDOW_SIZE);
  const height = Math.max(0, workArea.height - WHEEL_WINDOW_SIZE);
  const left = workArea.x + Math.min(EDGE_INSET, Math.floor(width / 2));
  const top = workArea.y + Math.min(EDGE_INSET, Math.floor(height / 2));
  const right = workArea.x + width - (left - workArea.x);
  const bottom = workArea.y + height - (top - workArea.y);
  const x = clamp(position.x + velocity.x * 0.14, left, right);
  const y = clamp(position.y + velocity.y * 0.14, top, bottom);
  const edgeX = x - left < right - x ? left : right;
  const edgeY = y - top < bottom - y ? top : bottom;
  const dx = Math.abs(x - edgeX);
  const dy = Math.abs(y - edgeY);
  return {
    x: dx <= dy || dx <= CORNER_REACH ? edgeX : x,
    y: dy < dx || dy <= CORNER_REACH ? edgeY : y,
  };
}

// Closed-form critically damped spring. A delayed frame changes the elapsed time, not the trajectory.
function springAxis(from: number, to: number, speed: number, seconds: number) {
  const omega = 24;
  const delta = from - to;
  const initial =
    Math.sign(to - from) *
    Math.min(Math.abs(delta) * omega, Math.max(0, Math.sign(to - from) * speed));
  return Math.round(
    to + (delta + (initial + omega * delta) * seconds) * Math.exp(-omega * seconds),
  );
}

type Sample = Point & { readonly time: number };
type Drag = {
  readonly origin: Point;
  readonly cursor: Point;
  readonly samples: Sample[];
  moved: boolean;
};

function defaultWheelPosition(workArea: Rect): Point {
  return clampToWorkArea(
    {
      x: workArea.x + workArea.width - WHEEL_WINDOW_SIZE - EDGE_INSET,
      y: workArea.y + workArea.height - WHEEL_WINDOW_SIZE - EDGE_INSET * 5,
    },
    workArea,
  );
}

/**
 * The expanded window keeps the wheel where it is and grows toward the middle of the work area,
 * so the card opens inward and upward from a wheel parked at an edge.
 */
export function expandedLayout(
  wheel: Point,
  workArea: Rect,
): { readonly bounds: Rect; readonly placement: DesktopFlywheelWidgetPlacement } {
  const { width, height } = EXPANDED_WINDOW_SIZE;
  const horizontal =
    wheel.x + WHEEL_WINDOW_SIZE / 2 > workArea.x + workArea.width / 2 ? "right" : "left";
  const vertical =
    wheel.y + WHEEL_WINDOW_SIZE / 2 > workArea.y + workArea.height / 3 ? "bottom" : "top";
  const x = clamp(
    horizontal === "right" ? wheel.x + WHEEL_WINDOW_SIZE - width : wheel.x,
    workArea.x,
    workArea.x + workArea.width - width,
  );
  const y = clamp(
    vertical === "bottom" ? wheel.y + WHEEL_WINDOW_SIZE - height : wheel.y,
    workArea.y,
    workArea.y + workArea.height - height,
  );
  const wheelLeft = wheel.x - x;
  const wheelTop = wheel.y - y;
  return {
    bounds: { x, y, width, height },
    placement: {
      horizontal,
      vertical,
      offsetX: horizontal === "right" ? width - WHEEL_WINDOW_SIZE - wheelLeft : wheelLeft,
      offsetY: vertical === "bottom" ? height - WHEEL_WINDOW_SIZE - wheelTop : wheelTop,
    },
  };
}

/**
 * Whether the wheel should be on screen. Without a main window it shows only while the server
 * keeps the app alive, so closing the last window still quits when nothing holds it open.
 */
function shouldShowWheel(input: {
  readonly enabled: boolean;
  readonly marker: FlywheelMarker;
  readonly hasMainWindow: boolean;
}): boolean {
  return (
    input.enabled &&
    input.marker.sessions.length > 0 &&
    (input.marker.keepAlive || input.hasMainWindow)
  );
}

const { logInfo, logWarning } = makeComponentLogger("flywheel-overlay");

export class FlywheelOverlayWindow extends Context.Service<
  FlywheelOverlayWindow,
  {
    /** Shows, keeps or retires the wheel for the latest marker. */
    readonly sync: (marker: FlywheelMarker) => Effect.Effect<void>;
    readonly enabled: Effect.Effect<boolean>;
    /** Persists the setting; turning it on shows the wheel again when sessions are live. */
    readonly setEnabled: (enabled: boolean) => Effect.Effect<void>;
    /** Only the current frontend's widget document may exchange desktop IPC. */
    readonly window: Effect.Effect<Option.Option<Electron.BrowserWindow>>;
    readonly place: Effect.Effect<DesktopFlywheelWidgetPlacement>;
    /** One `setBounds` per call; the renderer animates the card itself. */
    readonly setExpanded: (expanded: boolean) => Effect.Effect<void>;
    readonly beginDrag: Effect.Effect<void>;
    readonly endDrag: (reducedMotion: boolean) => Effect.Effect<"click" | "landed" | "cancelled">;
  }
>()("@t3tools/desktop/window/FlywheelOverlayWindow") {}

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
  const widgetUrl = `${getDesktopUrl(environment.isDevelopment)}#${FLYWHEEL_WIDGET_PATH}`;
  const desktopState = yield* DesktopState.DesktopState;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const screen = yield* ElectronScreen.ElectronScreen;
  const scope = yield* Effect.scope;
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);

  let overlay: Electron.BrowserWindow | null = null;
  let source: DesktopCustomFrontend.CustomFrontendSource | undefined;
  let position: Point | null = null;
  let expanded = false;
  let lastMarker = EMPTY_FLYWHEEL_MARKER;
  const retireFiber = yield* Ref.make<Option.Option<Fiber.Fiber<void>>>(Option.none());

  const workAreaFor = (point: Point) => screen.workAreaMatching(wheelBounds(point));

  const restorePosition = Effect.gen(function* () {
    const saved = (yield* desktopSettings.get).flywheelWidgetPosition;
    if (saved !== null) return clampToWorkArea(saved, yield* workAreaFor(saved));
    return defaultWheelPosition(yield* screen.primaryWorkArea);
  });

  const live = () => (overlay !== null && !overlay.isDestroyed() ? overlay : null);

  let drag: Drag | null = null;
  let flight: object | null = null;
  let scale = 1;
  let positionChanged = false;
  const savePosition = Effect.gen(function* () {
    if (!positionChanged || !position) return;
    positionChanged = false;
    yield* desktopSettings
      .setFlywheelWidgetPosition(position)
      .pipe(
        Effect.catch((error) =>
          logWarning("could not save the flywheel wheel position", { error }),
        ),
      );
  });
  const stopMotion = () => {
    drag = null;
    flight = null;
  };

  const move = (window: Electron.BrowserWindow, at: Point) => {
    if (window !== live()) {
      if (window === overlay) stopMotion();
      return;
    }
    if (position?.x === at.x && position.y === at.y) return;
    const nextScale = screen.scaleFactor(wheelBounds(at));
    // On fractional Windows DPI, Electron's setPosition rounds the previous bounds
    // outwards on every move, growing the renderer by pixels throughout a throw.
    if (nextScale !== scale || (environment.platform === "win32" && !Number.isInteger(nextScale))) {
      window.setBounds(wheelBounds(at));
    } else {
      window.setPosition(at.x, at.y);
    }
    scale = nextScale;
    position = at;
    positionChanged = true;
  };

  const sample = Effect.fnUntraced(function* (window: Electron.BrowserWindow, current: Drag) {
    const cursor = yield* screen.cursor;
    const time = yield* Clock.currentTimeMillis;
    const dx = cursor.x - current.cursor.x;
    const dy = cursor.y - current.cursor.y;
    if (!current.moved && Math.hypot(dx, dy) >= 4) current.moved = true;
    const at = { x: current.origin.x + dx, y: current.origin.y + dy };
    if (current.moved) move(window, at);
    const samples = current.samples;
    samples.push({ ...at, time });
    while (samples.length > 1 && samples[0]!.time < time - VELOCITY_WINDOW_MS) samples.shift();
  });

  const cancelRetire = Ref.getAndSet(retireFiber, Option.none()).pipe(
    Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: Fiber.interrupt })),
  );

  const destroy = Effect.gen(function* () {
    stopMotion();
    yield* cancelRetire;
    const window = live();
    overlay = null;
    expanded = false;
    if (window !== null) window.destroy();
  });

  const collapseTo = (window: Electron.BrowserWindow, at: Point) => {
    window.setBounds(wheelBounds(at));
    expanded = false;
  };

  // Keeps the wheel on a connected display after monitors change.
  const reclamp = Effect.gen(function* () {
    const window = live();
    if (window === null || position === null) return;
    stopMotion();
    const area = yield* workAreaFor(position);
    const at = clampToWorkArea(position, area);
    position = at;
    if (!expanded) {
      collapseTo(window, at);
      yield* savePosition;
      return;
    }
    const layout = expandedLayout(at, area);
    window.setBounds(layout.bounds);
    window.webContents.send(FLYWHEEL_WIDGET_PLACEMENT_CHANNEL, layout.placement);
  });

  const create = Effect.gen(function* () {
    const at = yield* restorePosition;
    positionChanged = false;
    position = at;
    const window = yield* electronWindow.create(
      {
        ...wheelBounds(at),
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        hasShadow: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        title: environment.displayName,
        webPreferences: {
          preload: environment.preloadPath,
          additionalArguments: ["--flywheel-widget"],
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
      { auxiliary: true },
    );
    overlay = window;
    source = frontend.current();
    expanded = false;
    window.setAlwaysOnTop(true, "floating");
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.on("will-redirect", (event) => event.preventDefault());
    window.webContents.on("did-start-loading", stopMotion);
    window.webContents.on("render-process-gone", () => {
      if (!window.isDestroyed()) window.destroy();
    });
    window.once("ready-to-show", () => {
      if (!window.isDestroyed()) window.showInactive();
    });
    const detachDisplays = yield* screen.onDisplaysChanged(() => {
      runFork(reclamp);
    });
    window.once("closed", () => {
      detachDisplays();
      if (overlay === window) {
        stopMotion();
        overlay = null;
      }
    });
    void window.loadURL(widgetUrl).then(
      () => runFork(logInfo("flywheel wheel shown")),
      () => {
        if (window.isDestroyed()) return;
        window.destroy();
        runFork(logWarning("could not load the flywheel wheel"));
      },
    );
  }).pipe(
    Effect.catch((error) => logWarning("could not show the flywheel wheel", { error })),
    Effect.withSpan("FlywheelOverlayWindow.create"),
  );

  const retireAfterCompletion = Effect.gen(function* () {
    if (Option.isSome(yield* Ref.get(retireFiber))) return;
    const window = live();
    if (window === null) return;
    window.webContents.send(FLYWHEEL_WIDGET_COMPLETED_CHANNEL);
    const fiber = yield* Effect.sleep(COMPLETION_HOLD).pipe(
      Effect.andThen(Ref.set(retireFiber, Option.none())),
      Effect.andThen(destroy),
      Effect.forkIn(scope),
    );
    yield* Ref.set(retireFiber, Option.some(fiber));
  });

  const sync = Effect.fn("FlywheelOverlayWindow.sync")(function* (marker: FlywheelMarker) {
    lastMarker = marker;
    const { flywheelWidgetEnabled: enabled } = yield* desktopSettings.get;
    if (yield* Ref.get(desktopState.quitting)) return;
    const hasMainWindow = Option.isSome(yield* electronWindow.currentMainOrFirst);
    if (shouldShowWheel({ enabled, marker, hasMainWindow })) {
      yield* cancelRetire;
      if (live() === null) yield* create;
      return;
    }
    if (live() === null) return;
    // The last session finished: show the check, then go. Anything else hides at once.
    if (enabled && marker.sessions.length === 0 && (marker.keepAlive || hasMainWindow)) {
      yield* retireAfterCompletion;
      return;
    }
    yield* destroy;
  });

  yield* Effect.addFinalizer(() => destroy);
  yield* frontend.onChange(() => {
    live()?.destroy();
    if (lastMarker.sessions.length > 0) runFork(sync(lastMarker));
  });

  return FlywheelOverlayWindow.of({
    sync,
    enabled: desktopSettings.get.pipe(Effect.map((settings) => settings.flywheelWidgetEnabled)),
    setEnabled: Effect.fn("FlywheelOverlayWindow.setEnabled")(function* (enabled) {
      yield* desktopSettings
        .setFlywheelWidgetEnabled(enabled)
        .pipe(
          Effect.catch((error) =>
            logWarning("could not save the flywheel wheel setting", { error }),
          ),
        );
      if (!enabled) yield* destroy;
      yield* sync(lastMarker);
    }),
    window: Effect.sync(() => {
      const window = live();
      return window !== null &&
        source === frontend.current() &&
        window.webContents.mainFrame.url === widgetUrl
        ? Option.some(window)
        : Option.none();
    }),
    place: Effect.gen(function* () {
      stopMotion();
      yield* savePosition;
      const at = position ?? { x: 0, y: 0 };
      return expandedLayout(at, yield* workAreaFor(at)).placement;
    }).pipe(Effect.withSpan("FlywheelOverlayWindow.place")),
    setExpanded: Effect.fn("FlywheelOverlayWindow.setExpanded")(function* (next) {
      const window = live();
      const at = position;
      if (window === null || at === null || next === expanded) return;
      stopMotion();
      if (!next) {
        collapseTo(window, at);
        return;
      }
      window.setBounds(expandedLayout(at, yield* workAreaFor(at)).bounds);
      expanded = true;
      window.focus();
      yield* savePosition;
    }),
    beginDrag: Effect.gen(function* () {
      const window = live();
      if (!window || expanded || !position) return;
      stopMotion();
      const cursor = yield* screen.cursor;
      scale = screen.scaleFactor(wheelBounds(position));
      const current: Drag = {
        cursor,
        origin: position,
        moved: false,
        samples: [{ ...position, time: yield* Clock.currentTimeMillis }],
      };
      drag = current;
      yield* Effect.gen(function* () {
        while (drag === current) {
          yield* Effect.sleep(FRAME_MS);
          if (drag === current) yield* sample(window, current);
        }
      }).pipe(Effect.forkIn(scope));
    }),
    endDrag: Effect.fn("FlywheelOverlayWindow.endDrag")(function* (reducedMotion) {
      const window = live();
      const current = drag;
      if (!window || !current || expanded) return "cancelled" as const;
      drag = null;
      yield* sample(window, current);
      if (!current.moved) {
        yield* savePosition;
        return "click" as const;
      }
      const start = current.samples[0]!;
      const from = current.samples.at(-1)!;
      const elapsed = Math.max(12, from.time - start.time) / 1000;
      const velocity = { x: (from.x - start.x) / elapsed, y: (from.y - start.y) / elapsed };
      const token = {};
      flight = token;
      const target = snapToEdges(from, yield* workAreaFor(from), velocity);
      if (!reducedMotion) {
        while (flight === token) {
          yield* Effect.sleep(FRAME_MS);
          if (flight !== token) return "cancelled" as const;
          const seconds = ((yield* Clock.currentTimeMillis) - from.time) / 1000;
          const x = springAxis(from.x, target.x, velocity.x, seconds);
          const y = springAxis(from.y, target.y, velocity.y, seconds);
          if ((x === target.x && y === target.y) || seconds >= 0.6) break;
          move(window, { x, y });
        }
      }
      if (flight !== token) return "cancelled" as const;
      flight = null;
      move(window, target);
      yield* savePosition;
      return "landed" as const;
    }),
  });
});

export const layer = Layer.effect(FlywheelOverlayWindow, make);
