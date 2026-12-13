import { ipcRenderer } from "electron";
import { ADD_TO_THREAD_TOOLTIP, isTitlecatFilesPage } from "@t3tools/shared/panther/addToThread";
import { titlecatChromeRecord } from "../TitlecatChromeBridge.ts";
import { addToThreadIcon } from "../overlayIcon.ts";
import { WORK_ADD_COMMITMENT } from "./protocol.ts";

function recordId(action: Element) {
  if (action.getAttribute("aria-label") !== "Hide file" && action.textContent?.trim() !== "Unhide")
    return null;
  const view = action.nextElementSibling;
  if (
    !(view instanceof HTMLAnchorElement) ||
    view.origin !== location.origin ||
    view.username ||
    view.password
  )
    return null;
  const match = /^\/title-commitments\/([a-f\d-]+)(?:\/[\w-]+)?\/?$/i.exec(view.pathname);
  return titlecatChromeRecord({ kind: "commitment", id: match?.[1]?.toLowerCase() })?.id ?? null;
}

function install() {
  const buttons = new Map<HTMLButtonElement, HTMLButtonElement>();
  function sync() {
    const listing = isTitlecatFilesPage(location.href);
    for (const [action, button] of buttons) {
      if (listing && action.isConnected && button.nextElementSibling === action && recordId(action))
        continue;
      button.remove();
      buttons.delete(action);
    }
    if (!listing) return;
    for (const action of document.querySelectorAll<HTMLButtonElement>(
      "tbody tr > td:last-child > div > button:first-of-type",
    )) {
      if (buttons.has(action) || action.hasAttribute("data-panther-add") || !recordId(action))
        continue;
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.pantherAdd = "";
      button.title = ADD_TO_THREAD_TOOLTIP;
      button.setAttribute("aria-label", "Add to thread");
      button.className = action.className;
      button.append(addToThreadIcon(16));
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (
          !event.isTrusted ||
          !isTitlecatFilesPage(location.href) ||
          button.nextElementSibling !== action ||
          !action.closest("tbody tr > td:last-child") ||
          !button.checkVisibility({ visibilityProperty: true })
        )
          return;
        const id = recordId(action);
        if (id) ipcRenderer.send(WORK_ADD_COMMITMENT, id, event.shiftKey);
      });
      buttons.set(action, button);
      action.before(button);
    }
  }

  // TitleCat uses in-page navigation and replaces rows when filters or pagination change.
  let queued = false;
  new MutationObserver((changes) => {
    if (queued || (!buttons.size && !isTitlecatFilesPage(location.href))) return;
    if (
      !changes.some(
        ({ target, addedNodes }) =>
          (target instanceof Element && target.closest("table")) ||
          Array.from(addedNodes).some(
            (node) =>
              node instanceof Element && (node.matches("table") || node.querySelector("table")),
          ),
      ) &&
      !Array.from(buttons.keys()).some((action) => !action.isConnected)
    )
      return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      sync();
    });
  }).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["href"],
  });
  sync();
}

if (process.isMainFrame && process.contextIsolated) {
  window.addEventListener("DOMContentLoaded", install, { once: true });
}
