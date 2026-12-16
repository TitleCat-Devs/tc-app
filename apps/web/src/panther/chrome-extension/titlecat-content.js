/* global chrome */
import {
  ADD_TO_THREAD_PATH,
  ADD_TO_THREAD_TOOLTIP,
  isTitlecatFilesPage,
} from "@t3tools/shared/panther/addToThread";
import { titlecatCommitmentRowUrl, titlecatRecordCaptureUrl } from "./captureUrl.js";

const ROW_ACTIONS = "tbody tr > td:last-child > div > button:not([data-panther-add-to-thread])";
const HEADER_DIVIDER = 'div[aria-hidden="true"][class~="sm:h-6"][class~="sm:w-px"]';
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
  button.className =
    "inline-flex items-center gap-1.5 px-2 py-2 border border-gray-300 text-gray-400 rounded-md hover:bg-gray-100 hover:text-gray-700 whitespace-nowrap text-xs";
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
    rowButtons.set(action, { button, url });
    action.before(button);
  }
}

function syncPageButton(url) {
  const divider = url ? document.querySelector(`div.sticky:has(h1) ${HEADER_DIVIDER}`) : null;
  const header = url && !divider ? document.querySelector("header:has(h1)") : null;
  const target =
    divider?.parentElement ??
    header ??
    (url ? document.querySelector('main, [role="main"]') : null);
  if (
    pageAction?.url === url &&
    pageAction.button.parentElement === target &&
    (!divider || pageAction.button.nextElementSibling === divider)
  ) {
    return;
  }
  pageAction?.button.remove();
  pageAction = undefined;
  if (!url || !target) return;

  const button = createButton(
    url,
    (current) => target.contains(current) && titlecatRecordCaptureUrl(location.href) === url,
  );
  if (!divider) button.style.margin = "8px";
  pageAction = { button, url, divider };
  if (divider) divider.before(button);
  else if (header) header.append(button);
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
// TitleCat can replace the record header or listing rows without leaving the document.
new MutationObserver((changes) => {
  if (queued) return;
  if (
    pageAction &&
    (!pageAction.button.isConnected ||
      (pageAction.divider && pageAction.button.nextElementSibling !== pageAction.divider))
  ) {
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
  } else if (
    !pageAction?.divider &&
    titlecatRecordCaptureUrl(location.href) &&
    (!pageAction ||
      changes.some(({ addedNodes }) =>
        Array.from(addedNodes).some(
          (node) =>
            node instanceof Element &&
            (node.matches(HEADER_DIVIDER) || node.querySelector(HEADER_DIVIDER)),
        ),
      ))
  ) {
    scheduleSync();
  }
}).observe(document, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["href", "aria-label"],
});

sync();
