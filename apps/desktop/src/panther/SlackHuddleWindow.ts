import * as Electron from "electron";

import { PANTHER_SLACK_HUDDLE_LAYOUT_CHANNEL } from "./channels.ts";

export function attachSlackHuddleWindow(
  popup: Electron.BrowserWindow,
  guest: Electron.WebContents,
) {
  const contents = popup.webContents;
  const opener = guest.mainFrame;
  let full: {
    bounds: Electron.Rectangle;
    maximized: boolean;
    resizable: boolean;
    onTop: boolean;
  } | null = null;

  const restore = () => {
    if (!full || popup.isDestroyed()) return;
    const saved = full;
    full = null;
    popup.setResizable(saved.resizable);
    popup.setAlwaysOnTop(saved.onTop);
    popup.setBounds(saved.bounds);
    if (saved.maximized) popup.maximize();
  };

  // Slack auto-sizes its mini window to the gallery after a resize. A shared
  // screen or another participant joining must not expand the controls bar.
  contents.on("content-bounds-updated", (event) => {
    if (full) event.preventDefault();
  });
  contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) restore();
  });
  contents.on("render-process-gone", restore);
  const release = () => {
    guest.off("did-navigate", release);
    guest.off("render-process-gone", release);
    guest.off("destroyed", release);
    if (contents.isDestroyed()) return;
    contents.ipc.removeHandler(PANTHER_SLACK_HUDDLE_LAYOUT_CHANNEL);
    if (contents.mainFrame.origin === "https://app.slack.com") {
      contents.send(PANTHER_SLACK_HUDDLE_LAYOUT_CHANNEL);
    }
    restore();
  };
  guest.once("did-navigate", release);
  guest.once("render-process-gone", release);
  guest.once("destroyed", release);
  popup.once("closed", release);

  contents.ipc.handle(PANTHER_SLACK_HUDDLE_LAYOUT_CHANNEL, (event, layout: unknown) => {
    const frame = event.senderFrame;
    if (
      !frame ||
      frame.detached ||
      frame !== contents.mainFrame ||
      frame.origin !== "https://app.slack.com" ||
      (frame.url !== "about:blank" && !frame.url.startsWith("https://app.slack.com/")) ||
      guest.isDestroyed() ||
      guest.session !== contents.session ||
      opener.detached ||
      opener !== guest.mainFrame ||
      opener !== contents.opener ||
      opener.origin !== frame.origin
    )
      return false;
    if (layout === "full") {
      restore();
      return true;
    }
    if ((layout !== "floating" && layout !== "bar") || popup.isFullScreen()) return false;

    const bounds = popup.getBounds();
    const area = Electron.screen.getDisplayMatching(bounds).workArea;
    const content = popup.getContentBounds();
    const zoom = contents.getZoomFactor();
    const width = Math.ceil(536 * zoom) + bounds.width - content.width;
    const height = Math.ceil((layout === "bar" ? 56 : 360) * zoom) + bounds.height - content.height;
    if (width > area.width || height > area.height) return false;
    const right = area.x + area.width - width;
    const bottom = area.y + area.height - height;
    const x = full ? bounds.x : right - 16;
    const y = full ? bounds.y + bounds.height - height : bottom - 16;
    full ??= {
      bounds: popup.getNormalBounds(),
      maximized: popup.isMaximized(),
      resizable: popup.isResizable(),
      onTop: popup.isAlwaysOnTop(),
    };
    if (popup.isMaximized()) popup.unmaximize();
    popup.setResizable(false);
    popup.setAlwaysOnTop(true);
    popup.setBounds({
      x: Math.max(area.x, Math.min(x, right)),
      y: Math.max(area.y, Math.min(y, bottom)),
      width,
      height,
    });
    return true;
  });
}
