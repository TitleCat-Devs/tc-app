/* global chrome */
import {
  ADD_TO_THREAD_PATH,
  ADD_TO_THREAD_TOOLTIP,
  isTitlecatFilesPage,
} from "@t3tools/shared/panther/addToThread";
import { titlecatCommitmentRowUrl, titlecatRecordCaptureUrl } from "./captureUrl.js";

const ROW_ACTIONS = "tbody tr > td:last-child > div > button:not([data-panther-add-to-thread])";
const SVG_NS = "http://www.w3.org/2000/svg";

function rowRecordUrl(action) {
  if (
    action.getAttribute("aria-label") !== "Hide file" &&
    action.textContent?.trim() !== "Unhide"
  ) {
    return null;
  }
  const view = action.nextElementSibling;
  return view instanceof HTMLAnchorElement ? titlecatCommitmentRowUrl(view.href) : null;
}

function icon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  const path = document.createElementNS(SVG_NS, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", ADD_TO_THREAD_PATH);
  svg.append(path);
  return svg;
}

async function addToThread(button, url, newThread) {
  button.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({
      type: "pantherCaptureRecord",
      url,
      newThread,
    });
    if (!result?.ok) button.title = "Couldn’t add to thread. Try again.";
    else if (!result.panelOpened) button.title = "Added. Open Panther from Chrome’s toolbar.";
    else button.title = ADD_TO_THREAD_TOOLTIP;
  } catch {
    button.title = "Couldn’t add to thread. Reload the page and try again.";
  } finally {
    button.disabled = false;
  }
}

function createButton(url, isCurrent) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.pantherAddToThread = "";
  button.setAttribute("aria-label", "Add to thread");
  button.setAttribute("aria-description", "Shift-click to start a new thread.");
  button.title = ADD_TO_THREAD_TOOLTIP;
  button.append(icon());
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (
      !event.isTrusted ||
      !isCurrent(button) ||
      !button.checkVisibility({ visibilityProperty: true })
    ) {
      return;
    }
    void addToThread(button, url, event.shiftKey);
  });
  return button;
}

const rowButtons = new Map();
let pageAction;

function syncRowButtons(listing) {
  for (const [action, { button, url }] of rowButtons) {
    if (
      listing &&
      button.nextElementSibling === action &&
      action.isConnected &&
      action.matches(ROW_ACTIONS) &&
      rowRecordUrl(action) === url
    ) {
      continue;
    }
    button.remove();
    rowButtons.delete(action);
  }
  if (!listing) return;

  for (const action of document.querySelectorAll(ROW_ACTIONS)) {
    if (rowButtons.has(action)) continue;
    const url = rowRecordUrl(action);
    if (!url) continue;

    const button = createButton(
      url,
      (current) =>
        isTitlecatFilesPage(location.href) &&
        current.nextElementSibling === action &&
        action.matches(ROW_ACTIONS) &&
        rowRecordUrl(action) === url,
    );
    button.className = action.className;
    rowButtons.set(action, { button, url });
    action.before(button);
  }
}

function syncPageButton(url) {
  if (pageAction?.url === url && pageAction.button.isConnected) return;
  pageAction?.button.remove();
  pageAction = undefined;
  if (!url) return;

  const header = document.querySelector("header:has(h1)");
  const target = header ?? document.querySelector('main, [role="main"]');
  if (!target) return;
  const button = createButton(
    url,
    (current) => target.contains(current) && titlecatRecordCaptureUrl(location.href) === url,
  );
  button.append(document.createTextNode("Add to thread"));
  Object.assign(button.style, {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    padding: "6px 10px",
    margin: "8px",
    border: "1px solid currentColor",
    borderRadius: "6px",
    color: "inherit",
    cursor: "pointer",
    fontSize: "13px",
  });
  pageAction = { button, url };
  if (header) header.append(button);
  else target.prepend(button);
}

function sync() {
  syncRowButtons(isTitlecatFilesPage(location.href));
  syncPageButton(titlecatRecordCaptureUrl(location.href));
}

let queued = false;
function scheduleSync() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    sync();
  });
}

window.navigation?.addEventListener("currententrychange", scheduleSync);
// Listing navigation and pagination can replace rows without leaving the document.
new MutationObserver((changes) => {
  if (queued) return;
  if (pageAction && !pageAction.button.isConnected) {
    scheduleSync();
  } else if (isTitlecatFilesPage(location.href)) {
    if (
      changes.some(
        ({ target, addedNodes }) =>
          (target instanceof Element && target.closest("table")) ||
          Array.from(addedNodes).some(
            (node) =>
              node instanceof Element && (node.matches("table") || node.querySelector("table")),
          ),
      ) ||
      Array.from(rowButtons.keys()).some((action) => !action.isConnected)
    ) {
      scheduleSync();
    }
  } else if (!pageAction && titlecatRecordCaptureUrl(location.href)) {
    scheduleSync();
  }
}).observe(document, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["href", "aria-label"],
});

sync();
