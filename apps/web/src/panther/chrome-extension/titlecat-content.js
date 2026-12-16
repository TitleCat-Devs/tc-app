/* global chrome */
import { isTitlecatFilesPage } from "@t3tools/shared/panther/addToThread";
import { titlecatCommitmentRowUrl, titlecatRecordCaptureUrl } from "./captureUrl";
import { mountItemControls, watchLinkedSessions } from "./itemControls.js";
import { recordWebItem } from "./webItems";

const ROW_ACTIONS = "tbody tr > td:last-child > div > button";
const HEADER_DIVIDER = 'div[aria-hidden="true"][class~="sm:h-6"][class~="sm:w-px"]';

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

function createControls(url, isCurrent) {
  return mountItemControls({
    item: recordWebItem(url),
    bordered: true,
    isCurrent,
    capture: (newThread) => ({ type: "pantherCaptureRecord", url, newThread }),
  });
}

const rowButtons = new Map();
let pageAction;
const refresh = watchLinkedSessions(() => [
  ...Array.from(rowButtons.values(), ({ controls }) => controls),
  ...(pageAction ? [pageAction.controls] : []),
]);

function syncRowButtons(listing) {
  for (const [action, { controls, url }] of rowButtons) {
    if (
      listing &&
      controls.host.nextElementSibling === action &&
      action.isConnected &&
      action.matches(ROW_ACTIONS) &&
      rowRecordUrl(action) === url
    ) {
      continue;
    }
    controls.remove();
    rowButtons.delete(action);
  }
  if (!listing) return;

  for (const action of document.querySelectorAll(ROW_ACTIONS)) {
    if (rowButtons.has(action)) continue;
    const url = rowRecordUrl(action);
    if (!url) continue;

    const controls = createControls(
      url,
      (current) =>
        isTitlecatFilesPage(location.href) &&
        current.nextElementSibling === action &&
        action.matches(ROW_ACTIONS) &&
        rowRecordUrl(action) === url,
    );
    rowButtons.set(action, { controls, url });
    action.before(controls.host);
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
    pageAction.controls.host.parentElement === target &&
    (!divider || pageAction.controls.host.nextElementSibling === divider)
  ) {
    return;
  }
  pageAction?.controls.remove();
  pageAction = undefined;
  if (!url || !target) return;

  const controls = createControls(
    url,
    (current) => target.contains(current) && titlecatRecordCaptureUrl(location.href) === url,
  );
  if (!divider) controls.host.style.margin = "8px";
  pageAction = { controls, url, divider };
  if (divider) divider.before(controls.host);
  else if (header) header.append(controls.host);
  else target.prepend(controls.host);
}

function sync() {
  syncRowButtons(isTitlecatFilesPage(location.href));
  syncPageButton(titlecatRecordCaptureUrl(location.href));
  refresh();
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
    (!pageAction.controls.host.isConnected ||
      (pageAction.divider && pageAction.controls.host.nextElementSibling !== pageAction.divider))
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
