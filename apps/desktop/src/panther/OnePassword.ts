// oxlint-disable effecttsgo/node-builtin-import -- Native menu clicks invoke macOS Launch Services outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as Electron from "electron";

const autofillFeatures = ["nativeAPIs", "webContents"];
let stopAutofill: (() => void) | undefined;

// Electron exposes accessibility app-wide. Only enable it at the user's request and
// leave any settings another assistive tool changed during that time alone.
function enableAutofill(contents: Electron.WebContents) {
  const previous = Electron.app.getAccessibilitySupportFeatures();
  if (autofillFeatures.every((feature) => previous.includes(feature))) return;
  Electron.app.setAccessibilitySupportFeatures([...new Set([...previous, ...autofillFeatures])]);
  const enabled = Electron.app.getAccessibilitySupportFeatures();
  const stop = () => {
    clearTimeout(timer);
    contents.off("did-navigate", stop);
    contents.off("destroyed", stop);
    stopAutofill = undefined;
    const active = Electron.app.getAccessibilitySupportFeatures();
    if (active.length === enabled.length && enabled.every((feature) => active.includes(feature))) {
      Electron.app.setAccessibilitySupportFeatures(previous);
    }
  };
  // oxlint-disable-next-line effecttsgo/global-timers -- Native menu clicks run outside Effect and the deadline outlives the menu.
  const timer = setTimeout(stop, 60_000);
  contents.once("did-navigate", stop);
  contents.once("destroyed", stop);
  stopAutofill = stop;
}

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
  const items: Electron.MenuItemConstructorOptions[] = [{ type: "separator" }];
  const active = Electron.app.getAccessibilitySupportFeatures();
  const stop = stopAutofill;
  if (stop || !autofillFeatures.every((feature) => active.includes(feature))) {
    items.push({
      label: stop ? "End Autofill accessibility" : "Enable accessibility for Autofill",
      sublabel: stop
        ? "Restore Panther’s previous settings"
        : "All Panther windows for one minute. Then press ⌘\\",
      click: () => {
        if (!current() || stopAutofill !== stop) return;
        if (stop) stop();
        else enableAutofill(contents);
      },
    });
  }
  items.push(
    {
      label: "Open 1Password",
      sublabel: destination,
      accessibilityLabel: `Open 1Password. ${destination}. ${shortcuts}`,
      click: () => {
        if (current()) openOnePassword(window);
      },
    },
    { label: shortcuts, enabled: false },
    {
      label: `Open ${site.host} in default browser`,
      sublabel: "Opens the site’s home page. Browser logins stay separate.",
      click: () => {
        if (!current()) return;
        // Login URLs can carry authorization codes and one-time state. Only hand off the origin.
        void Electron.shell.openExternal(site.origin + "/").catch(() => {
          if (window.isDestroyed()) return;
          void Electron.dialog
            .showMessageBox(window, {
              type: "warning",
              message: "Couldn’t open your default browser",
              detail: `Visit ${site.host} in your browser to sign in.`,
              buttons: ["OK"],
            })
            .catch(() => undefined);
        });
      },
    },
  );
  return items;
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
