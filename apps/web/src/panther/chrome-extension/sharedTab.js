/* global chrome */
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { httpPageUrl, shareDebugger } from "./shareCdp.js";

const storage = chrome.storage.session;
const statusPrefix = "pantherChromeShare:";
const socketPath = "/api/panther/chrome-share";
const maxMessageSize = 24 * 1024 * 1024;
const sharesByWindow = new Map();
const sharesByTab = new Map();
const clearStaleStatus = storage.get(null).then(async (items) => {
  const keys = Object.keys(items).filter((key) => key.startsWith(statusPrefix));
  if (keys.length > 0) await storage.remove(keys);
});
void clearStaleStatus.catch(() => undefined);

const failure = (error) => ({
  ok: false,
  error: (typeof error === "string"
    ? error
    : error?.message || "Chrome couldn’t share this tab."
  ).slice(0, 512),
});

function closeShare(share, reason) {
  if (share.signal.aborted) return;
  share.abort.abort(reason);
  share.socket?.close();
}

function displayStatus(share) {
  const url = new URL(share.info.url);
  url.search = "";
  url.hash = "";
  return { ...share.info, url: url.href };
}

function updateLocation(share, url, title) {
  if (!share.info.url || share.signal.aborted) return;
  if (url && url.href !== share.info.url) {
    share.info.url = url.href;
    share.info.title = url.hostname;
  }
  if (title) share.info.title = title.slice(0, 512);
  if (!share.status) return;
  const status = displayStatus(share);
  if (share.status.url === status.url && share.status.title === status.title) return;
  share.status = status;
  share.statusWrite = share.statusWrite
    .then(async () => {
      if (!share.signal.aborted) await storage.set({ [statusPrefix + share.windowId]: status });
    })
    .catch((error) => closeShare(share, failure(error).error));
}

function send(share, message) {
  if (share.signal.aborted || share.socket?.readyState !== WebSocket.OPEN) return;
  const encoded = JSON.stringify(message);
  if (encoded.length + share.socket.bufferedAmount <= maxMessageSize) {
    share.socket.send(encoded);
  } else {
    closeShare(share, "The shared tab sent too much data.");
  }
}

async function socketAddress(value) {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    (url.protocol !== "wss:" && !(url.protocol === "ws:" && isLocalLoopbackHost(url.hostname))) ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname !== socketPath ||
    !url.searchParams.get("wsTicket") ||
    url.searchParams.size !== 1
  ) {
    throw new Error("Panther returned an invalid browser sharing address.");
  }
  const protocol = url.protocol === "wss:" ? "https:" : "http:";
  if (!(await chrome.permissions.contains({ origins: [`${protocol}//${url.hostname}/*`] }))) {
    throw new Error("Allow Chrome to reach this Panther environment before sharing a tab.");
  }
  return url.href;
}

async function checkActiveTab(share) {
  const tab = await chrome.tabs.get(share.tabId);
  if (tab.windowId !== share.windowId || !tab.active || tab.discarded || tab.incognito) {
    throw new Error("Select the tab you want to share and try again.");
  }
  return tab;
}

async function runCommand(share, message) {
  if (
    !Number.isSafeInteger(message.id) ||
    typeof message.method !== "string" ||
    !/^[A-Za-z]+\.[A-Za-z]+$/.test(message.method) ||
    (message.params !== undefined &&
      (!message.params || typeof message.params !== "object" || Array.isArray(message.params))) ||
    (message.sessionId !== undefined && typeof message.sessionId !== "string")
  ) {
    closeShare(share, "Panther sent an invalid browser command.");
    return;
  }
  try {
    const result = await share.cdp.send(message);
    send(share, { type: "response", id: message.id, result: result ?? {} });
  } catch (error) {
    send(share, { type: "response", id: message.id, error: failure(error).error });
  }
}

function connectSocket(share, address) {
  const { promise, resolve } = Promise.withResolvers();
  try {
    share.socket = new WebSocket(address);
  } catch {
    throw new Error("Chrome couldn’t reach Panther to share this tab.");
  }
  share.socket.addEventListener("open", () => {
    share.readySent = true;
    send(share, {
      type: "ready",
      targetId: share.targetId,
      url: share.info.url,
      title: share.info.title,
    });
  });
  share.socket.addEventListener("error", () => {
    closeShare(share, "Chrome couldn’t reach Panther to share this tab.");
  });
  share.socket.addEventListener("close", () => {
    closeShare(share, "Panther disconnected from the shared tab.");
  });
  share.socket.addEventListener("message", ({ data }) => {
    if (share.signal.aborted) return;
    let message;
    try {
      if (typeof data === "string" && data.length <= maxMessageSize) message = JSON.parse(data);
    } catch {
      // The closed share handles malformed frames below.
    }
    if (message?.type === "ping") {
      send(share, { type: "pong" });
    } else if (message?.type === "connected" && share.readySent) {
      resolve();
    } else if (message?.type === "command" && share.readySent) {
      void runCommand(share, message);
    } else {
      const error = message?.type === "error" && typeof message.error === "string" && message.error;
      closeShare(share, error || "Panther sent an invalid response while sharing the tab.");
    }
  });
  return promise;
}

async function runShare(share, socketUrl, ready) {
  const key = statusPrefix + share.windowId;
  const aborted = new Promise((resolve) =>
    share.signal.addEventListener("abort", resolve, { once: true }),
  );
  let outcome;
  try {
    await clearStaleStatus;
    const address = await socketAddress(socketUrl);
    share.signal.throwIfAborted();
    const [tab, browserWindow] = await Promise.all([
      checkActiveTab(share),
      chrome.windows.get(share.windowId),
    ]);
    const target =
      tab.url === undefined
        ? (await chrome.debugger.getTargets()).find(
            ({ tabId, type }) => tabId === share.tabId && type === "page",
          )
        : undefined;
    if (browserWindow.type !== "normal" || !httpPageUrl(tab.url ?? target?.url)) {
      throw new Error("Select an HTTP or HTTPS page in a normal Chrome window to share it.");
    }
    share.signal.throwIfAborted();
    await chrome.debugger.attach(share.debuggee, "1.3");
    share.attached = true;
    share.signal.throwIfAborted();

    await checkActiveTab(share);
    await chrome.debugger.sendCommand(share.debuggee, "Page.enable");
    const { targetInfo } = await chrome.debugger.sendCommand(
      share.debuggee,
      "Target.getTargetInfo",
    );
    if (
      targetInfo?.type !== "page" ||
      !httpPageUrl(targetInfo.url) ||
      targetInfo.url.length > 8192 ||
      !targetInfo.targetId
    ) {
      throw new Error("The shared tab must stay on an HTTP or HTTPS page.");
    }
    share.targetId = targetInfo.targetId;
    share.mainFrameId = targetInfo.targetId;
    share.info.url = targetInfo.url;
    share.info.title = targetInfo.title?.slice(0, 512) || new URL(targetInfo.url).hostname;
    share.cdp = shareDebugger(share.debuggee, share.targetId);
    share.signal.throwIfAborted();

    const deadline = setTimeout(
      () => closeShare(share, "Panther didn’t confirm the shared tab."),
      25_000,
    );
    try {
      await Promise.race([connectSocket(share, address), aborted]);
      share.signal.throwIfAborted();
    } finally {
      clearTimeout(deadline);
    }
    share.status = displayStatus(share);
    share.statusWrite = storage.set({ [key]: share.status });
    await share.statusWrite;
    share.signal.throwIfAborted();
    ready({ ok: true });
    await aborted;
  } catch (error) {
    outcome = failure(error);
    closeShare(share, outcome.error);
  } finally {
    await Promise.allSettled([
      share.attached ? chrome.debugger.detach(share.debuggee) : undefined,
      (share.statusWrite ?? Promise.resolve())
        .catch(() => undefined)
        .then(() => storage.remove(key)),
    ]);
    sharesByTab.delete(share.tabId);
    sharesByWindow.delete(share.windowId);
    if (outcome) ready(outcome);
  }
}

export function isShareMessage(message) {
  return (
    message?.type === "pantherChromeShareStart" ||
    message?.type === "pantherChromeShareStop" ||
    message?.type === "pantherChromeShareStatus"
  );
}

export async function handleShareMessage(message) {
  const existing = sharesByWindow.get(message.windowId);
  if (message.type === "pantherChromeShareStop") {
    if (existing) {
      closeShare(existing, "You stopped sharing the Chrome tab.");
      await existing.done;
    }
    return { ok: true };
  }
  if (message.type === "pantherChromeShareStatus") {
    return { ok: true, share: existing?.signal.aborted ? null : (existing?.status ?? null) };
  }
  if (existing || sharesByTab.has(message.tabId)) {
    return failure("Stop sharing the current Chrome tab before starting another share.");
  }
  if (
    !Number.isSafeInteger(message.tabId) ||
    message.tabId < 0 ||
    typeof message.threadId !== "string" ||
    !message.threadId ||
    typeof message.environmentId !== "string" ||
    !message.environmentId
  ) {
    return failure("Select a Chrome tab and a Panther thread to share it.");
  }
  const abort = new AbortController();
  const share = {
    abort,
    signal: abort.signal,
    windowId: message.windowId,
    tabId: message.tabId,
    debuggee: { tabId: message.tabId },
    info: { threadId: message.threadId, environmentId: message.environmentId },
  };
  const ready = Promise.withResolvers();
  sharesByWindow.set(share.windowId, share);
  sharesByTab.set(share.tabId, share);
  share.done = runShare(share, message.socketUrl, ready.resolve);
  return ready.promise;
}

function stopTab(tabId, reason) {
  const share = sharesByTab.get(tabId);
  if (share) closeShare(share, reason);
}

chrome.tabs.onRemoved.addListener((tabId) => stopTab(tabId, "The shared Chrome tab was closed."));
chrome.tabs.onDetached.addListener((tabId) =>
  stopTab(tabId, "The shared Chrome tab moved to another window."),
);
chrome.tabs.onReplaced.addListener((_addedId, removedId) =>
  stopTab(removedId, "Chrome replaced the shared tab."),
);
chrome.tabs.onUpdated.addListener((tabId, change) => {
  const url = httpPageUrl(change.url);
  if ((change.url !== undefined && !url) || change.discarded) {
    stopTab(tabId, "The shared tab left the HTTP or HTTPS page.");
    return;
  }
  const share = sharesByTab.get(tabId);
  if (share && (url || change.title)) updateLocation(share, url, change.title);
});
chrome.windows.onRemoved.addListener((windowId) => {
  const share = sharesByWindow.get(windowId);
  if (share) closeShare(share, "The shared Chrome window was closed.");
});
chrome.debugger.onDetach.addListener(({ tabId, sessionId }) => {
  const share = sharesByTab.get(tabId);
  if (!share || sessionId !== undefined) return;
  share.attached = false;
  closeShare(share, "Chrome disconnected the shared tab debugger.");
});
chrome.debugger.onEvent.addListener((source, method, params) => {
  const share = sharesByTab.get(source.tabId);
  if (!share || share.signal.aborted) return;
  const topFrame = source.sessionId === undefined;
  const newDocument =
    topFrame && method === "Page.frameNavigated" && params?.frame && !params.frame.parentId;
  const sameDocument =
    topFrame && method === "Page.navigatedWithinDocument" && params?.frameId === share.mainFrameId;
  if (newDocument || sameDocument) {
    const url = httpPageUrl(newDocument ? params.frame.url : params.url);
    if (!url) {
      closeShare(share, "The shared tab left the HTTP or HTTPS page.");
      return;
    }
    if (newDocument) share.mainFrameId = params.frame.id;
    updateLocation(share, url);
  } else if (method === "Page.domContentEventFired" && topFrame) {
    const url = share.info.url;
    void chrome.debugger
      .sendCommand(share.debuggee, "Target.getTargetInfo")
      .then(({ targetInfo }) => {
        if (targetInfo && targetInfo.url === url && share.info.url === url) {
          updateLocation(share, null, targetInfo.title);
        }
      })
      .catch(() => undefined);
  }
  if (!share.readySent) return;
  const event = share.cdp.event(source, method, params);
  if (event) send(share, event);
});
