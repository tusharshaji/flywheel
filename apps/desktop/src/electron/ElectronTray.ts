import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as Electron from "electron";

export interface ElectronTrayInput {
  readonly iconPath: string;
  readonly tooltip: string;
  readonly menu: ReadonlyArray<Electron.MenuItemConstructorOptions>;
  readonly onClick: () => void;
}

class ElectronTrayError extends Schema.TaggedError<ElectronTrayError>()("ElectronTrayError", {
  operation: Schema.Literals(["show", "hide"]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Could not ${this.operation} the tray icon.`;
  }
}

/** One system tray icon. `show` creates it or updates it in place. */
export class ElectronTray extends Context.Service<
  ElectronTray,
  {
    readonly show: (input: ElectronTrayInput) => Effect.Effect<void, ElectronTrayError>;
    readonly hide: Effect.Effect<void>;
  }
>()("@t3tools/desktop/electron/ElectronTray") {}

// Tray icons render at 16 DIP; Windows picks the right size from an .ico itself.
function trayImage(iconPath: string): Electron.NativeImage {
  const image = Electron.nativeImage.createFromPath(iconPath);
  return iconPath.endsWith(".ico") ? image : image.resize({ width: 16, height: 16 });
}

/** @public */
export const make = Effect.gen(function* () {
  let tray: Electron.Tray | null = null;
  let iconPath: string | null = null;
  let onClick: () => void = () => {};

  const destroy = () => {
    if (tray !== null && !tray.isDestroyed()) tray.destroy();
    tray = null;
    iconPath = null;
  };
  yield* Effect.addFinalizer(() => Effect.sync(destroy));

  return ElectronTray.of({
    show: Effect.fn("ElectronTray.show")(function* (input) {
      yield* Effect.try({
        try: () => {
          onClick = input.onClick;
          if (tray === null || tray.isDestroyed()) {
            tray = new Electron.Tray(trayImage(input.iconPath));
            iconPath = input.iconPath;
            tray.on("click", () => onClick());
          } else if (iconPath !== input.iconPath) {
            tray.setImage(trayImage(input.iconPath));
            iconPath = input.iconPath;
          }
          tray.setToolTip(input.tooltip);
          tray.setContextMenu(Electron.Menu.buildFromTemplate([...input.menu]));
        },
        catch: (cause) => new ElectronTrayError({ operation: "show", cause }),
      });
    }),
    hide: Effect.try({
      try: destroy,
      catch: (cause) => new ElectronTrayError({ operation: "hide", cause }),
    }).pipe(Effect.ignore, Effect.withSpan("ElectronTray.hide")),
  });
});

export const layer = Layer.effect(ElectronTray, make);
