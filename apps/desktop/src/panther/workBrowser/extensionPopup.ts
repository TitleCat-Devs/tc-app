import type { WorkExtensionName } from "@t3tools/contracts";
import * as Electron from "electron";
import { packages, extensionOrigin } from "./packages.ts";
import { WORK_EXTENSION_LAYOUT } from "./protocol.ts";
import { webAddress } from "./policy.ts";

const popupWidths = { "1Password": 600, TitleCat: 380, Granola: 320, Webshare: 380 };

export function popupBounds(rect: Electron.Rectangle, size: { width: number; height: number }) {
  const width = Math.min(size.width, rect.width);
  const height = Math.min(size.height, rect.height);
  return { x: rect.x + rect.width - width, y: rect.y, width, height };
}

export function openPopup(
  name: WorkExtensionName,
  preferences: Electron.WebPreferences,
  {
    restrict,
    current,
    visible,
    changed,
    closePopup,
    open,
    fail,
  }: {
    restrict: (contents: Electron.WebContents) => void;
    current: (view: Electron.WebContentsView) => boolean;
    visible: () => boolean;
    changed: () => void;
    closePopup: () => void;
    open: (url: string) => void;
    fail: () => void;
  },
) {
  const view = new Electron.WebContentsView({ webPreferences: preferences });
  view.setBorderRadius(8);
  const url = extensionOrigin(name) + packages[name].popup;
  const popup = { view, name, width: popupWidths[name], height: 1 };
  const contents = view.webContents;
  const close = () => {
    if (!current(view)) return;
    closePopup();
  };
  restrict(contents);
  contents.on("dom-ready", () => {
    if (current(view) && contents.getURL() === url)
      contents.send(WORK_EXTENSION_LAYOUT, name, popupWidths[name]);
  });
  contents.ipc.on(WORK_EXTENSION_LAYOUT, (event, width: unknown, height: unknown) => {
    if (
      !current(view) ||
      event.senderFrame !== contents.mainFrame ||
      contents.getURL() !== url ||
      typeof width !== "number" ||
      !Number.isSafeInteger(width) ||
      width < 1 ||
      width > popupWidths[name] ||
      typeof height !== "number" ||
      !Number.isSafeInteger(height) ||
      height < 1
    )
      return;
    if (popup.width === width && popup.height === height) return;
    popup.width = width;
    popup.height = height;
    changed();
  });
  contents.once("destroyed", close);
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.key !== "Escape") return;
    event.preventDefault();
    close();
  });
  contents.on("will-navigate", (event) => {
    if (!webAddress(event.url)) return;
    event.preventDefault();
    open(event.url);
  });
  void contents.loadURL(url).then(
    () => {
      if (current(view) && visible()) contents.focus();
    },
    () => {
      if (!current(view)) return;
      fail();
      close();
    },
  );
  return popup;
}
