/* global chrome */
import { isTitlecatFilesPage } from "@t3tools/shared/panther/addToThread";
import {
  chromeUpdateMarker,
  compareChromeVersions,
  isChromeVersion,
} from "@t3tools/shared/panther/chromeExtension";
import { capturePageUrl, titlecatCommitmentRowUrl, titlecatRecordCaptureUrl } from "./captureUrl";
import {
  CHROME_TITLECAT_REFRESH_LOCK,
  CHROME_TITLECAT_SESSION_CHANGED,
} from "./chromeTitlecatAccount.ts";
import { chromeTabThreadKey, isChromeTabThread } from "./runtime.ts";
import { chromeIsIdle, handleShareMessage, isShareMessage, maintenanceAlarm } from "./sharedTab.js";
import { checkedWebItem } from "./webItems";
import {
  invalidateChromeItemSessions,
  querySiteSessions,
  siteSessionTarget,
} from "./webItemWorker.js";

const storage = chrome.storage.session;
const pendingWrites = new Map();
let managedInstall;

async function reloadManagedUpdate() {
  if (managedInstall === false || !chromeIsIdle() || pendingWrites.size) return;
  const response = await fetch(chrome.runtime.getURL(chromeUpdateMarker), { cache: "no-store" });
  if (!response.ok) return;
  const { version } = await response.json();
  managedInstall = isChromeVersion(version);
  if (!managedInstall || compareChromeVersions(version, chrome.runtime.getManifest().version) <= 0)
    return;

  const [panels, captures] = await Promise.all([
    chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] }),
    storage.get(null),
  ]);
  const hasCaptures = Object.keys(captures).some((key) => key.startsWith("pantherCapture:"));
  if (panels.length || hasCaptures) return;
  // Reloading during rotation could discard the new grant after TitleCat consumed the old one.
  await navigator.locks.request(CHROME_TITLECAT_REFRESH_LOCK, { ifAvailable: true }, (lock) => {
    if (lock && !pendingWrites.size && chromeIsIdle()) chrome.runtime.reload();
  });
}

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === maintenanceAlarm) void reloadManagedUpdate().catch(() => undefined);
});

const contextMenus = new Map([
  ["pantherPage", { kind: "page", newThread: false, title: "Add page to Panther thread" }],
  ["pantherNewPage", { kind: "page", newThread: true, title: "Add page to new Panther thread" }],
  [
    "pantherSelection",
    { kind: "selection", newThread: false, title: "Add selection to Panther thread" },
  ],
  [
    "pantherNewSelection",
    { kind: "selection", newThread: true, title: "Add selection to new Panther thread" },
  ],
]);

function captureKey(windowId) {
  return `pantherCapture:${windowId}`;
}

function updateQueue(windowId, update) {
  const key = captureKey(windowId);
  // Capture and acknowledgement share one writer so they cannot overwrite each other.
  const previous = pendingWrites.get(windowId) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      const snapshot = await storage.get(key);
      const queue = snapshot[key] ?? [];
      const captures = await update(queue);
      if (captures === queue) return;
      if (captures.length) await storage.set({ [key]: captures });
      else await storage.remove(key);
    });
  pendingWrites.set(windowId, next);
  const release = () => {
    if (pendingWrites.get(windowId) === next) pendingWrites.delete(windowId);
  };
  void next.then(release, release);
  return next;
}

async function openCapture(windowId, capture) {
  // Chrome's gesture expires as soon as the listener yields. Open before reading storage.
  const opened = chrome.sidePanel.open({ windowId }).then(
    () => true,
    () => false,
  );
  await updateQueue(windowId, (queue) => [...queue, { id: crypto.randomUUID(), ...capture }]);
  return { ok: true, panelOpened: await opened };
}

function validWindow(windowId) {
  return Number.isSafeInteger(windowId) && windowId >= 0;
}

function isPanelSender(sender) {
  const path = chrome.runtime.getManifest().side_panel?.default_path;
  return Boolean(path && sender.url?.split("#", 1)[0] === chrome.runtime.getURL(path));
}

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
  chrome.contextMenus.removeAll(() => {
    if (chrome.runtime.lastError) return;
    for (const [id, menu] of contextMenus) {
      chrome.contextMenus.create({
        id,
        title: menu.title,
        contexts: [menu.kind],
        documentUrlPatterns: ["http://*/*", "https://*/*"],
      });
    }
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const menu = contextMenus.get(info.menuItemId);
  const windowId = tab?.windowId;
  if (!menu || !validWindow(windowId)) return;
  const source = info.frameUrl ?? info.pageUrl;
  const page = capturePageUrl(source);
  if (!page) return;

  const text = menu.kind === "selection" ? info.selectionText?.trim().slice(0, 12_000) : undefined;
  if (menu.kind === "selection" && !text) return;

  const recordUrl = titlecatRecordCaptureUrl(source);
  page.search = "";
  page.hash = "";
  const title = !recordUrl && !info.frameUrl ? tab.title?.trim().slice(0, 512) : undefined;
  void openCapture(windowId, {
    kind: recordUrl && menu.kind === "page" ? "titlecat-record" : menu.kind,
    url: recordUrl ?? page.href,
    tabId: tab.id,
    newThread: menu.newThread,
    ...(title ? { title } : {}),
    ...(text ? { text } : {}),
  }).catch(() => console.error("Couldn’t save the Panther capture."));
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (isShareMessage(message)) {
    if (
      !isPanelSender(sender) ||
      (message.windowId !== undefined && !validWindow(message.windowId))
    )
      return;
    if (message.type === CHROME_TITLECAT_SESSION_CHANGED) invalidateChromeItemSessions(true);
    void handleShareMessage(message).then(respond);
    return true;
  }
  if (message?.type === "pantherCaptureAck") {
    const { windowId, id, destination } = message;
    if (
      !isPanelSender(sender) ||
      !validWindow(windowId) ||
      typeof id !== "string" ||
      (destination !== undefined && !isChromeTabThread(destination))
    )
      return;
    void updateQueue(windowId, async (queue) => {
      const tabId = queue.find((capture) => capture.id === id)?.tabId;
      if (destination && Number.isSafeInteger(tabId) && tabId >= 0) {
        const tab = await chrome.tabs.get(tabId).catch(() => undefined);
        if (tab) await storage.set({ [chromeTabThreadKey(tabId)]: destination });
      }
      return queue.filter((capture) => capture.id !== id);
    }).then(
      () => respond({ ok: true }),
      () => respond({ ok: false }),
    );
    return true;
  }

  const windowId = sender.tab?.windowId;
  if (sender.frameId === 0 && validWindow(windowId) && Number.isSafeInteger(sender.tab.id)) {
    if (message?.type === "pantherItemSessions") {
      void querySiteSessions(sender, message).then(respond, () => respond(null));
      return true;
    }
    if (message?.type === "pantherOpenItemSession") {
      const target = siteSessionTarget(sender, message);
      if (!target) {
        respond({ ok: false });
        return;
      }
      void openCapture(windowId, {
        kind: "open-linked-session",
        tabId: sender.tab.id,
        ...(target.threadId
          ? { destination: { environmentId: target.environmentId, threadId: target.threadId } }
          : {}),
        profile: target.profile,
        publication: target.publication,
        newThread: false,
      }).then(respond, () => respond({ ok: false }));
      return true;
    }
    if (
      message?.type === "pantherCaptureItem" &&
      typeof message.newThread === "boolean" &&
      message.item &&
      typeof message.item === "object"
    ) {
      const item = checkedWebItem(sender.url, message.item);
      if (item) {
        void openCapture(windowId, {
          kind: "workspace-item",
          item,
          url: item.url,
          tabId: sender.tab.id,
          newThread: message.newThread,
        }).then(respond, () => respond({ ok: false }));
        return true;
      }
    }
  }
  if (message?.type === "pantherItemSessionsChanged" && isPanelSender(sender)) {
    invalidateChromeItemSessions();
    return;
  }
  if (
    message?.type !== "pantherCaptureRecord" ||
    typeof message.newThread !== "boolean" ||
    sender.frameId !== 0 ||
    !validWindow(windowId)
  ) {
    return;
  }

  const senderUrl = capturePageUrl(sender.url);
  if (!senderUrl) return;
  const recordUrl = isTitlecatFilesPage(senderUrl.href)
    ? titlecatCommitmentRowUrl(message.url)
    : titlecatRecordCaptureUrl(senderUrl.href);
  if (!recordUrl || recordUrl !== message.url) return;

  void openCapture(windowId, {
    kind: "titlecat-record",
    url: recordUrl,
    tabId: sender.tab.id,
    newThread: message.newThread,
  }).then(respond, () => respond({ ok: false }));
  return true;
});

chrome.tabs.onRemoved.addListener((tabId, { windowId }) => {
  void updateQueue(windowId, async (queue) => {
    await storage.remove(chromeTabThreadKey(tabId));
    const remaining = queue.filter((capture) => capture.tabId !== tabId);
    return remaining.length === queue.length ? queue : remaining;
  }).catch(() => undefined);
});

chrome.windows.onRemoved.addListener((windowId) => {
  void updateQueue(windowId, () => []).catch(() => undefined);
  void storage.remove(`pantherPanelThread:${windowId}`).catch(() => undefined);
});
