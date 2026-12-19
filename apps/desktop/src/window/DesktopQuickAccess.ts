import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

class DesktopQuickAccessError extends Schema.TaggedError<DesktopQuickAccessError>()(
  "DesktopQuickAccessError",
  { cause: Schema.Defect() },
) {}

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

const PERSONAL_AGENT_ACCELERATOR = "CommandOrControl+Shift+H";
const OPEN_PERSONAL_AGENT_SCRIPT =
  'window.dispatchEvent(new CustomEvent("t3:open-personal-agent"));';

function focusMainWindow(win: Electron.BrowserWindow | undefined, openPersonalAgent: boolean) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (openPersonalAgent && !win.webContents.isDestroyed()) {
    void win.webContents.executeJavaScript(OPEN_PERSONAL_AGENT_SCRIPT).catch(() => undefined);
  }
}

/**
 * Installs Windows system tray access and a global hotkey (Ctrl/Cmd+Shift+H) that brings T3 Code
 * to the foreground and jumps directly to the pinned Personal Agent.
 */
export const install = Effect.fn("desktop.quickAccess.install")(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const assets = yield* DesktopAssets.DesktopAssets;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());

  const reveal = (openPersonalAgent: boolean) => {
    const existing = Electron.BrowserWindow.getAllWindows().find((win) => !win.isDestroyed());
    if (existing) {
      focusMainWindow(existing, openPersonalAgent);
      return;
    }
    void runPromise(desktopWindow.ensureMain)
      .then(() => {
        const created = Electron.BrowserWindow.getAllWindows().find((win) => !win.isDestroyed());
        focusMainWindow(created, openPersonalAgent);
      })
      .catch(() => undefined);
  };

  const registeredHotkey = yield* Effect.try({
    try: () =>
      Electron.globalShortcut.register(PERSONAL_AGENT_ACCELERATOR, () => {
        reveal(true);
      }),
    catch: (cause) => new DesktopQuickAccessError({ cause }),
  }).pipe(Effect.orElseSucceed(() => false));

  let tray: Electron.Tray | null = null;
  if (environment.platform === "win32") {
    const icons = yield* assets.iconPaths;
    const iconPath = Option.getOrElse(icons.ico, () => Option.getOrElse(icons.png, () => ""));
    if (iconPath.length > 0) {
      tray = yield* Effect.try({
        try: () => {
          const image = Electron.nativeImage.createFromPath(iconPath);
          if (image.isEmpty()) return null;
          const created = new Electron.Tray(image);
          created.setToolTip("T3 Code");
          created.on("click", () => reveal(false));
          created.on("double-click", () => reveal(true));
          created.setContextMenu(
            Electron.Menu.buildFromTemplate([
              {
                label: "Open Personal Agent (Ctrl+Shift+H)",
                click: () => reveal(true),
              },
              {
                label: "Show T3 Code",
                click: () => reveal(false),
              },
              { type: "separator" },
              {
                label: "Quit T3 Code",
                click: () => Electron.app.quit(),
              },
            ]),
          );
          return created;
        },
        catch: (cause) => new DesktopQuickAccessError({ cause }),
      }).pipe(Effect.orElseSucceed(() => null));
    }
  }

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (registeredHotkey) {
        try {
          Electron.globalShortcut.unregister(PERSONAL_AGENT_ACCELERATOR);
        } catch {}
      }
      if (tray !== null && !tray.isDestroyed()) {
        tray.destroy();
      }
    }),
  );
});
