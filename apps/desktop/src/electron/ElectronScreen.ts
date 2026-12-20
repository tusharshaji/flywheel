import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Electron from "electron";

export type ElectronScreenRect = Pick<Electron.Rectangle, "x" | "y" | "width" | "height">;

/** Display work areas. Electron's `screen` is only usable once the app is ready. */
export class ElectronScreen extends Context.Service<
  ElectronScreen,
  {
    readonly cursor: Effect.Effect<Electron.Point>;
    readonly scaleFactor: (rect: ElectronScreenRect) => number;
    readonly workAreaMatching: (rect: ElectronScreenRect) => Effect.Effect<ElectronScreenRect>;
    readonly primaryWorkArea: Effect.Effect<ElectronScreenRect>;
    /** Calls `listener` whenever a display is added, removed or rescaled; returns the detach. */
    readonly onDisplaysChanged: (listener: () => void) => Effect.Effect<() => void>;
  }
>()("@t3tools/desktop/electron/ElectronScreen") {}

const primaryWorkArea = Effect.sync(() => Electron.screen.getPrimaryDisplay().workArea);

export const layer = Layer.succeed(
  ElectronScreen,
  ElectronScreen.of({
    cursor: Effect.sync(() => Electron.screen.getCursorScreenPoint()),
    scaleFactor: (rect) => Electron.screen.getDisplayMatching(rect).scaleFactor,
    workAreaMatching: Effect.fn("ElectronScreen.workAreaMatching")(function* (rect) {
      return yield* Effect.sync(() => Electron.screen.getDisplayMatching(rect).workArea).pipe(
        // A rect off every display still needs somewhere to land.
        Effect.catchDefect(() => primaryWorkArea),
      );
    }),
    primaryWorkArea: primaryWorkArea.pipe(Effect.withSpan("ElectronScreen.primaryWorkArea")),
    onDisplaysChanged: Effect.fn("ElectronScreen.onDisplaysChanged")(function* (listener) {
      return yield* Effect.sync(() => {
        Electron.screen.on("display-metrics-changed", listener);
        Electron.screen.on("display-added", listener);
        Electron.screen.on("display-removed", listener);
        return () => {
          Electron.screen.removeListener("display-metrics-changed", listener);
          Electron.screen.removeListener("display-added", listener);
          Electron.screen.removeListener("display-removed", listener);
        };
      });
    }),
  }),
);
