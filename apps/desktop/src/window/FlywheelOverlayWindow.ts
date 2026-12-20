import type { DesktopFlywheelWidgetPlacement } from "@t3tools/contracts";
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
export const WHEEL_WINDOW_SIZE = 48;
export const EXPANDED_WINDOW_SIZE = { width: 304, height: 392 } as const;
const FLYWHEEL_WIDGET_PATH = "/flywheel-widget";
const SNAP_DISTANCE = 24;
const DEFAULT_EDGE_MARGIN = 24;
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

/** Pulls the wheel flush to any work-area edge it was released near, then keeps it inside. */
export function snapToEdges(position: Point, workArea: Rect): Point {
  const right = workArea.x + workArea.width - WHEEL_WINDOW_SIZE;
  const bottom = workArea.y + workArea.height - WHEEL_WINDOW_SIZE;
  const x =
    position.x - workArea.x <= SNAP_DISTANCE
      ? workArea.x
      : right - position.x <= SNAP_DISTANCE
        ? right
        : position.x;
  const y =
    position.y - workArea.y <= SNAP_DISTANCE
      ? workArea.y
      : bottom - position.y <= SNAP_DISTANCE
        ? bottom
        : position.y;
  return clampToWorkArea({ x, y }, workArea);
}

function defaultWheelPosition(workArea: Rect): Point {
  return clampToWorkArea(
    {
      x: workArea.x + workArea.width - WHEEL_WINDOW_SIZE - DEFAULT_EDGE_MARGIN,
      y: workArea.y + workArea.height - WHEEL_WINDOW_SIZE - DEFAULT_EDGE_MARGIN * 3,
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
    readonly moveTo: (position: Point) => Effect.Effect<void>;
    readonly endDrag: Effect.Effect<void>;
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

  const cancelRetire = Ref.getAndSet(retireFiber, Option.none()).pipe(
    Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: Fiber.interrupt })),
  );

  const destroy = Effect.gen(function* () {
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
    const area = yield* workAreaFor(position);
    const at = clampToWorkArea(position, area);
    position = at;
    if (!expanded) {
      collapseTo(window, at);
      return;
    }
    const layout = expandedLayout(at, area);
    window.setBounds(layout.bounds);
    window.webContents.send(FLYWHEEL_WIDGET_PLACEMENT_CHANNEL, layout.placement);
  });

  const create = Effect.gen(function* () {
    const at = yield* restorePosition;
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
      if (overlay === window) overlay = null;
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
      const at = position ?? { x: 0, y: 0 };
      return expandedLayout(at, yield* workAreaFor(at)).placement;
    }).pipe(Effect.withSpan("FlywheelOverlayWindow.place")),
    setExpanded: Effect.fn("FlywheelOverlayWindow.setExpanded")(function* (next) {
      const window = live();
      const at = position;
      if (window === null || at === null || next === expanded) return;
      if (!next) {
        collapseTo(window, at);
        return;
      }
      window.setBounds(expandedLayout(at, yield* workAreaFor(at)).bounds);
      expanded = true;
      window.focus();
    }),
    // Untraced: a drag moves the wheel on every pointer move.
    moveTo: Effect.fnUntraced(function* (next) {
      const window = live();
      if (window === null || expanded) return;
      // setBounds, not setPosition: a frameless window crossing displays of different scale
      // can otherwise come out resized.
      yield* Effect.sync(() =>
        window.setBounds(wheelBounds({ x: Math.round(next.x), y: Math.round(next.y) })),
      );
    }),
    endDrag: Effect.gen(function* () {
      const window = live();
      if (window === null || expanded) return;
      const { x, y } = window.getBounds();
      const snapped = snapToEdges({ x, y }, yield* workAreaFor({ x, y }));
      position = snapped;
      if (snapped.x !== x || snapped.y !== y) window.setBounds(wheelBounds(snapped));
      yield* desktopSettings
        .setFlywheelWidgetPosition(snapped)
        .pipe(
          Effect.catch((error) =>
            logWarning("could not save the flywheel wheel position", { error }),
          ),
        );
    }).pipe(Effect.withSpan("FlywheelOverlayWindow.endDrag")),
  });
});

export const layer = Layer.effect(FlywheelOverlayWindow, make);
