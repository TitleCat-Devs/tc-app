// oxlint-disable effecttsgo/node-builtin-import -- Native menu clicks invoke macOS Launch Services outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as Electron from "electron";

function openOnePassword(window: Electron.BrowserWindow) {
  NodeChildProcess.execFile(
    "/usr/bin/open",
    ["-b", "com.1password.1password"],
    { env: {}, timeout: 10_000 },
    (error) => {
      if (!error || window.isDestroyed()) return;
      void Electron.dialog
        .showMessageBox(window, {
          type: "warning",
          message: "Couldn’t open 1Password",
          detail: "Make sure 1Password for Mac is installed and opens from Applications.",
          buttons: ["OK"],
          cancelId: 0,
        })
        .catch(() => undefined);
    },
  );
}

export function onePasswordMenuItems(
  window: Electron.BrowserWindow,
  contents: Electron.WebContents,
  { isEditable, frame, menuSourceType }: Electron.ContextMenuParams,
): Electron.MenuItemConstructorOptions[] {
  if (!isEditable || !frame || (menuSourceType !== "mouse" && menuSourceType !== "keyboard")) {
    return [];
  }
  if (frame.isDestroyed() || frame.detached) return [];
  const origin = frame.origin;
  const site = URL.parse(origin);
  if (!site || site.protocol !== "https:") return [];

  // Mounted guests share window focus. Only the focused frame can own this menu.
  const current = () =>
    !window.isDestroyed() &&
    window.isFocused() &&
    !contents.isDestroyed() &&
    contents.isFocused() &&
    contents.focusedFrame === frame &&
    !frame.isDestroyed() &&
    !frame.detached &&
    frame.origin === origin &&
    contents.mainFrame.origin === origin;
  if (!current()) return [];

  const quickAccess = Number.parseInt(process.getSystemVersion(), 10) >= 27 ? "⌥⌘\\" : "⇧⌘Space";
  const destination = `Check ${site.host} before filling`;
  const shortcuts = `Universal Autofill ⌘\\   ·   Quick Access ${quickAccess}`;
  return [
    { type: "separator" },
    {
      label: "Open 1Password",
      sublabel: destination,
      accessibilityLabel: `Open 1Password. ${destination}. ${shortcuts}`,
      click: () => {
        if (current()) openOnePassword(window);
      },
    },
    { label: shortcuts, enabled: false },
  ];
}

// Standalone sign-in and Meet windows don't inherit the browser guest's edit menu.
export function installWebAppEditMenu(window: Electron.BrowserWindow, platform: NodeJS.Platform) {
  if (platform !== "darwin") return;
  const contents = window.webContents;
  contents.on("did-create-window", (popup) => installWebAppEditMenu(popup, platform));
  contents.on("context-menu", (event, params) => {
    const items = onePasswordMenuItems(window, contents, params);
    if (!items.length) return;
    event.preventDefault();
    Electron.Menu.buildFromTemplate([
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste },
      { role: "selectAll", enabled: params.editFlags.canSelectAll },
      ...items,
    ]).popup({
      window,
      sourceType: params.menuSourceType,
      ...(params.frame ? { frame: params.frame } : {}),
    });
  });
}
