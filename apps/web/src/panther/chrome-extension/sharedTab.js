/* global chrome */
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import {
  CHROME_TITLECAT_SESSION_CHANGED,
  getChromeTitlecatSession,
  subscribeChromeTitlecatSession,
} from "./chromeTitlecatAccount.ts";
import {
  mintChromeConnectorSocketUrl,
  readChromeConnectorCatalog,
  renewChromeConnectorCredentialIfNeeded,
} from "./connectorAuth.ts";
import {
  listManagedChromeEnvironments,
  mintManagedChromeConnectorSocketUrl,
} from "./managedConnectorAuth.ts";
import { browserPageUrl, shareDebugger } from "./shareCdp.js";

const session = chrome.storage.session;
const statusPrefix = "pantherChromeConnection:";
const pauseKey = "pantherChromeConnectionPaused";
export const maintenanceAlarm = "pantherChromeConnection";
const socketPath = "/api/panther/chrome-share";
const maxMessageSize = 24 * 1024 * 1024;
const heartbeatTimeoutMs = 45_000;
const connections = new Map();
const attachmentsByTab = new Map();
const closingTabs = new Set();
let paused;
let commandsInProgress = 0;
let pauseWrite = session.get(pauseKey).then((value) => {
  paused ??= value[pauseKey] === true;
});
void pauseWrite.catch(() => undefined);
const clearStaleStatus = session.get(null).then(async (items) => {
  const keys = Object.keys(items).filter(
    (key) => key.startsWith(statusPrefix) || key.startsWith("pantherChromeShare:"),
  );
  if (keys.length > 0) await session.remove(keys);
});
void clearStaleStatus.catch(() => undefined);
let reconcilePending = Promise.resolve();
let reconcileRevision = 0;
let managedEnvironments = [];
let discoveryPending;

const failure = (error) => ({
  ok: false,
  error: (typeof error === "string"
    ? error
    : error?.message || "Chrome couldn’t complete the browser request."
  ).slice(0, 512),
});

function closeShare(share, reason) {
  if (share.signal.aborted) return;
  share.abort.abort(reason);
  share.socket?.close();
}

function send(share, message) {
  if (share.signal.aborted || share.socket?.readyState !== WebSocket.OPEN) return;
  const encoded = JSON.stringify(message);
  if (encoded.length + share.socket.bufferedAmount <= maxMessageSize) {
    share.socket.send(encoded);
  } else {
    closeShare(share, "Chrome sent too much browser data.");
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
  if (!(await hasHostPermission(hostPattern(url)))) {
    throw new Error("Allow Chrome to reach this Panther environment first.");
  }
  return url.href;
}

function hostPattern(url) {
  const protocol = url.protocol === "wss:" ? "https:" : "http:";
  return `${protocol}//${url.hostname}/*`;
}

function hasHostPermission(pattern) {
  return chrome.permissions.contains({ origins: [pattern] });
}

function setPaused(value) {
  paused = value;
  if (value) {
    for (const connection of connections.values()) {
      closeShare(connection, "Chrome browser control was cancelled.");
    }
  }
  pauseWrite = pauseWrite
    .catch(() => undefined)
    .then(() => (value ? session.set({ [pauseKey]: true }) : session.remove(pauseKey)));
  return pauseWrite;
}

function validId(id) {
  return Number.isSafeInteger(id) && id >= 0;
}

function eligibleTab(tab) {
  return validId(tab.id) && !tab.incognito && !tab.discarded;
}

function normalWindow(window) {
  return window.type === "normal" && !window.incognito;
}

function tabDetails(tab, target, activeWindowId) {
  const url = browserPageUrl(tab.url ?? target?.url);
  if (!url || url.href.length > 8192) return null;
  return {
    id: tab.id,
    url: url.href,
    title: (tab.title || target?.title || url.hostname || "Blank tab").slice(0, 512),
    active: tab.windowId === activeWindowId && tab.active === true,
  };
}

async function regularWindows(populate) {
  const windows = await chrome.windows.getAll({ windowTypes: ["normal"], populate });
  return windows.filter(normalWindow);
}

async function selectWindow(windowHint, windows) {
  const preferred =
    windows.find((window) => window.id === windowHint) ?? windows.find((window) => window.focused);
  if (preferred) return preferred.id;
  const previous = await chrome.windows
    .getLastFocused({ windowTypes: ["normal"] })
    .catch(() => undefined);
  return windows.find((window) => window.id === previous?.id)?.id ?? windows[0]?.id;
}

async function listTabs(share) {
  const [windows, targets] = await Promise.all([
    regularWindows(true),
    chrome.debugger.getTargets(),
  ]);
  const windowId = await selectWindow(share.windowHint, windows);
  const pages = new Map(
    targets.filter(({ type }) => type === "page").map((target) => [target.tabId, target]),
  );
  const tabs = [];
  for (const window of windows.toSorted(
    (left, right) => Number(right.id === windowId) - Number(left.id === windowId),
  )) {
    for (const tab of window.tabs ?? []) {
      if (!eligibleTab(tab)) continue;
      const details = tabDetails(tab, pages.get(tab.id), windowId);
      if (details) tabs.push(details);
    }
  }
  return {
    tabs: tabs.toSorted((left, right) => Number(right.active) - Number(left.active)).slice(0, 4096),
  };
}

async function verifyTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const window = await chrome.windows.get(tab.windowId);
  const target =
    tab.url === undefined
      ? (await chrome.debugger.getTargets()).find(
          (target) => target.type === "page" && target.tabId === tabId,
        )
      : undefined;
  if (!normalWindow(window) || !eligibleTab(tab) || !tabDetails(tab, target, tab.windowId)) {
    throw new Error(
      "This Chrome tab is unavailable. Use a regular tab with an HTTP or HTTPS page.",
    );
  }
}

function releaseTab(attachment, notify = true) {
  if (attachment.released) return attachment.released;
  const { share, debuggee } = attachment;
  if (notify && attachment.cdp) send(share, { type: "tabDetached", tabId: debuggee.tabId });
  attachment.released = attachment.initialized
    .catch(() => undefined)
    .then(async () => {
      if (attachment.attached) await chrome.debugger.detach(debuggee).catch(() => undefined);
      attachmentsByTab.delete(debuggee.tabId);
      share.attachments.delete(debuggee.tabId);
    });
  return attachment.released;
}

function checkAttachment(attachment) {
  attachment.share.signal.throwIfAborted();
  if (attachment.released) throw new Error("This Chrome tab disconnected.");
}

async function initializeAttachment(attachment) {
  const { debuggee } = attachment;
  await verifyTab(debuggee.tabId);
  checkAttachment(attachment);
  await chrome.debugger.attach(debuggee, "1.3");
  attachment.attached = true;
  checkAttachment(attachment);
  await verifyTab(debuggee.tabId);
  checkAttachment(attachment);
  await chrome.debugger.sendCommand(debuggee, "Page.enable");
  const { targetInfo } = await chrome.debugger.sendCommand(debuggee, "Target.getTargetInfo");
  checkAttachment(attachment);
  const url = browserPageUrl(targetInfo?.url);
  if (targetInfo?.type !== "page" || !url || url.href.length > 8192 || !targetInfo.targetId) {
    throw new Error("This Chrome tab left the pages Panther can control.");
  }
  attachment.mainFrameId = targetInfo.targetId;
  attachment.cdp = shareDebugger(debuggee, targetInfo.targetId);
  return {
    targetId: targetInfo.targetId,
    url: url.href,
    title: (targetInfo.title || url.hostname || "Blank tab").slice(0, 512),
  };
}

async function attachTab(share, tabId) {
  if (closingTabs.has(tabId)) throw new Error("This Chrome tab is closing.");
  let attachment = attachmentsByTab.get(tabId);
  if (attachment && attachment.share !== share) {
    throw new Error("Another Panther environment is using this Chrome tab.");
  }
  if (!attachment) {
    attachment = { share, debuggee: { tabId } };
    attachmentsByTab.set(tabId, attachment);
    share.attachments.set(tabId, attachment);
    attachment.initialized = initializeAttachment(attachment);
  }
  try {
    const ready = await attachment.initialized;
    checkAttachment(attachment);
    return ready;
  } catch (error) {
    await releaseTab(attachment, false);
    throw error;
  }
}

async function closeTab(share, tabId) {
  const attachment = attachmentsByTab.get(tabId);
  if (attachment && attachment.share !== share) {
    throw new Error("Another Panther environment is using this Chrome tab.");
  }
  if (closingTabs.has(tabId)) throw new Error("This Chrome tab is closing.");
  closingTabs.add(tabId);
  try {
    await verifyTab(tabId);
    share.signal.throwIfAborted();
    await chrome.tabs.remove(tabId);
    if (attachment) await releaseTab(attachment);
  } finally {
    closingTabs.delete(tabId);
  }
}

async function browserCommand(share, method, params) {
  if (method === "Panther.listTabs") return listTabs(share);
  if (method === "Panther.createTab") {
    const url = browserPageUrl(params?.url);
    const active = params?.active ?? false;
    if (!url || url.href.length > 8192 || typeof active !== "boolean") {
      throw new Error("Open an HTTP or HTTPS page or about:blank in Chrome.");
    }
    const windowId = await selectWindow(share.windowHint, await regularWindows(false));
    if (!validId(windowId)) throw new Error("Open a regular Chrome window to create a tab.");
    share.signal.throwIfAborted();
    const tab = await chrome.tabs.create({ windowId, url: url.href, active });
    if (!validId(tab.id)) throw new Error("Chrome didn’t return a tab ID.");
    return tabDetails({ ...tab, url: url.href }, undefined, windowId);
  }
  const tabId = params?.tabId;
  if (!validId(tabId)) throw new Error("Choose a Chrome tab.");
  if (method === "Panther.attachTab") return attachTab(share, tabId);
  if (method === "Panther.closeTab") return closeTab(share, tabId);
  if (method === "Panther.detachTab") {
    const attachment = share.attachments.get(tabId);
    if (attachment) await releaseTab(attachment);
    return;
  }
  throw new Error("This Chrome browser command is unavailable.");
}

async function runCommand(share, message) {
  if (
    !Number.isSafeInteger(message.id) ||
    typeof message.method !== "string" ||
    !/^[A-Za-z]+\.[A-Za-z]+$/.test(message.method) ||
    (message.params !== undefined &&
      (!message.params || typeof message.params !== "object" || Array.isArray(message.params))) ||
    (message.tabId !== undefined && !validId(message.tabId)) ||
    (message.sessionId !== undefined && typeof message.sessionId !== "string")
  ) {
    closeShare(share, "Panther sent an invalid browser command.");
    return;
  }
  commandsInProgress++;
  try {
    let result;
    if (
      message.method.startsWith("Panther.") &&
      message.tabId === undefined &&
      message.sessionId === undefined
    ) {
      result = await browserCommand(share, message.method, message.params);
    } else {
      const attachment = share.attachments.get(message.tabId);
      if (!attachment?.cdp || attachment.released || closingTabs.has(message.tabId)) {
        throw new Error("Panther hasn’t attached to that Chrome tab.");
      }
      result = await attachment.cdp.send(message);
    }
    send(share, { type: "response", id: message.id, result: result ?? {} });
  } catch (error) {
    send(share, { type: "response", id: message.id, error: failure(error).error });
  } finally {
    commandsInProgress--;
  }
}

export function chromeIsIdle() {
  return paused === false && commandsInProgress === 0 && attachmentsByTab.size === 0;
}

function connectSocket(share, address) {
  const { promise, resolve } = Promise.withResolvers();
  try {
    share.socket = new WebSocket(address);
  } catch {
    throw new Error("Chrome couldn’t reach Panther.");
  }
  share.socket.addEventListener("open", () => {
    share.readySent = true;
    share.lastMessageAt = Date.now();
    send(share, { type: "browserReady" });
  });
  share.socket.addEventListener("error", () => closeShare(share, "Chrome couldn’t reach Panther."));
  share.socket.addEventListener("close", () =>
    closeShare(share, "Panther disconnected from Chrome."),
  );
  share.socket.addEventListener("message", ({ data }) => {
    if (share.signal.aborted) return;
    share.lastMessageAt = Date.now();
    let message;
    try {
      if (typeof data === "string" && data.length <= maxMessageSize) message = JSON.parse(data);
    } catch {
      closeShare(share, "Panther sent an invalid browser response.");
      return;
    }
    if (message?.type === "ping") {
      send(share, { type: "pong" });
    } else if (message?.type === "connected" && share.readySent) {
      resolve();
    } else if (message?.type === "command" && share.readySent) {
      void runCommand(share, message);
    } else {
      const error = message?.type === "error" && typeof message.error === "string" && message.error;
      closeShare(share, error || "Panther sent an invalid browser response.");
    }
  });
  return promise;
}

async function runShare(share) {
  const key = statusPrefix + share.environmentId;
  const aborted = new Promise((resolve) =>
    share.signal.addEventListener("abort", resolve, { once: true }),
  );
  try {
    const url = share.managed
      ? await mintManagedChromeConnectorSocketUrl(share.managed, hasHostPermission, share.signal)
      : await mintChromeConnectorSocketUrl(share.environmentId, hasHostPermission, share.signal);
    share.signal.throwIfAborted();
    const address = await socketAddress(url);
    share.signal.throwIfAborted();
    const deadline = setTimeout(
      () => closeShare(share, "Panther didn’t confirm the Chrome connection."),
      25_000,
    );
    try {
      await Promise.race([connectSocket(share, address), aborted]);
      share.signal.throwIfAborted();
    } finally {
      clearTimeout(deadline);
    }
    share.origin = new URL(address).origin;
    await session.set({ [key]: true });
    await aborted;
  } catch (error) {
    closeShare(share, failure(error).error);
  } finally {
    await Promise.allSettled([
      session.remove(key),
      ...Array.from(share.attachments.values(), (attachment) => releaseTab(attachment, false)),
    ]);
    connections.delete(share.environmentId);
  }
}

function renewCredential(share) {
  // Managed sessions end on the host. A fresh relay grant reconnects after that socket closes.
  if (share.managed || !share.origin || share.renewing || share.signal.aborted) return;
  share.renewing = renewChromeConnectorCredentialIfNeeded(
    share.environmentId,
    share.origin,
    hasHostPermission,
    share.signal,
  )
    .catch((error) => {
      if (error?.kind === "unpaired" || error?.kind === "unauthorized") {
        closeShare(share, failure(error).error);
      }
    })
    .finally(() => {
      share.renewing = undefined;
    });
}

function connectEnvironment(environmentId, managed, windowHint) {
  const current = connections.get(environmentId);
  if (current) {
    if (windowHint !== undefined) current.windowHint = windowHint;
    renewCredential(current);
    return;
  }
  const abort = new AbortController();
  const share = {
    abort,
    signal: abort.signal,
    environmentId,
    managed,
    windowHint,
    attachments: new Map(),
  };
  connections.set(environmentId, share);
  share.done = runShare(share);
}

function reconcileConnections(windowHint) {
  const revision = ++reconcileRevision;
  const next = reconcilePending
    .catch(() => undefined)
    .then(async () => {
      const [catalog] = await Promise.all([
        readChromeConnectorCatalog(),
        clearStaleStatus,
        pauseWrite,
      ]);
      if (revision !== reconcileRevision) return;
      const paired = new Map(
        managedEnvironments
          .filter(({ environmentId }) => !catalog.excludedEnvironmentIds.has(environmentId))
          .map((environment) => [environment.environmentId, environment]),
      );
      for (const environmentId of catalog.directEnvironmentIds) paired.set(environmentId, null);
      for (const [environmentId, share] of connections) {
        const managed = paired.get(environmentId);
        if (
          !paired.has(environmentId) ||
          share.managed?.sessionId !== managed?.sessionId ||
          share.managed?.origin !== managed?.origin
        ) {
          closeShare(share, "This Panther environment is no longer paired.");
        }
      }
      if (paused) return;
      for (const [environmentId, managed] of paired) {
        const current = connections.get(environmentId);
        if (current?.origin && Date.now() - current.lastMessageAt > heartbeatTimeoutMs) {
          closeShare(current, "The Panther connection stopped responding.");
        }
        if (current?.signal.aborted) {
          void current.done.then(() => {
            if (!paused && revision === reconcileRevision)
              connectEnvironment(environmentId, managed, windowHint);
          });
        } else {
          connectEnvironment(environmentId, managed, windowHint);
        }
      }
    });
  reconcilePending = next;
  return next;
}

function refreshConnections() {
  void reconcileConnections().catch(() => undefined);
  void refreshManagedEnvironments().catch(() => undefined);
}

function refreshManagedEnvironments() {
  discoveryPending ??= pauseWrite
    .then(async () => {
      if (paused) return;
      managedEnvironments = await listManagedChromeEnvironments();
      await reconcileConnections();
    })
    .finally(() => {
      discoveryPending = undefined;
    });
  return discoveryPending;
}

async function chromeAccountChanged() {
  const account = await getChromeTitlecatSession();
  for (const share of connections.values()) {
    if (share.managed && share.managed.sessionId !== account?.id) {
      closeShare(share, "The connected TitleCat account changed.");
    }
  }
  managedEnvironments = managedEnvironments.filter(({ sessionId }) => sessionId === account?.id);
  await discoveryPending?.catch(() => undefined);
  await refreshManagedEnvironments();
}

async function ensureMaintenanceAlarm() {
  if (!(await chrome.alarms.get(maintenanceAlarm))) {
    await chrome.alarms.create(maintenanceAlarm, { periodInMinutes: 0.5 });
  }
}

chrome.runtime.onStartup.addListener(refreshConnections);
chrome.runtime.onInstalled.addListener(refreshConnections);
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === maintenanceAlarm) refreshConnections();
});
chrome.permissions.onRemoved.addListener(() => {
  for (const share of connections.values()) {
    if (!share.origin) continue;
    void hasHostPermission(hostPattern(new URL(share.origin)))
      .then((allowed) => {
        if (!allowed) closeShare(share, "Chrome access to Panther was removed.");
      })
      .catch(() => undefined);
  }
});
subscribeChromeTitlecatSession(() => {
  void chromeAccountChanged().catch(() => undefined);
});
void ensureMaintenanceAlarm().catch(() => undefined);

export function isShareMessage(message) {
  return (
    message?.type === "pantherChromeCatalogChanged" ||
    message?.type === "pantherChromeResume" ||
    message?.type === CHROME_TITLECAT_SESSION_CHANGED
  );
}

export async function handleShareMessage(message) {
  try {
    if (message.type === CHROME_TITLECAT_SESSION_CHANGED) {
      await chromeAccountChanged();
      return { ok: true };
    }
    if (message.type === "pantherChromeResume") {
      await setPaused(false);
      void refreshManagedEnvironments().catch(() => undefined);
    }
    await reconcileConnections(message.windowId);
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

function tabUnavailable(tabId) {
  const attachment = attachmentsByTab.get(tabId);
  if (attachment) void releaseTab(attachment);
}

chrome.tabs.onRemoved.addListener(tabUnavailable);
chrome.tabs.onAttached.addListener((tabId, { newWindowId }) => {
  const attachment = attachmentsByTab.get(tabId);
  if (!attachment) return;
  void chrome.windows.get(newWindowId).then(
    (window) => {
      if (!normalWindow(window)) void releaseTab(attachment);
    },
    () => releaseTab(attachment),
  );
});
chrome.tabs.onReplaced.addListener((_addedId, removedId) => tabUnavailable(removedId));
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if ((change.url !== undefined && !browserPageUrl(change.url)) || change.discarded)
    tabUnavailable(tabId);
});
chrome.debugger.onDetach.addListener(({ tabId, sessionId }, reason) => {
  const attachment = attachmentsByTab.get(tabId);
  if (!attachment || sessionId !== undefined) return;
  const { share } = attachment;
  attachment.attached = false;
  if (reason === "canceled_by_user" && !share.signal.aborted && !attachment.released) {
    void setPaused(true).catch(() => undefined);
  } else {
    void releaseTab(attachment);
  }
});
chrome.debugger.onEvent.addListener((source, method, params) => {
  const attachment = attachmentsByTab.get(source.tabId);
  if (!attachment || attachment.released || attachment.share.signal.aborted) return;
  if (source.sessionId === undefined) {
    const newDocument = method === "Page.frameNavigated" && params?.frame && !params.frame.parentId;
    const sameDocument =
      method === "Page.navigatedWithinDocument" && params?.frameId === attachment.mainFrameId;
    if (newDocument || sameDocument) {
      if (!browserPageUrl(newDocument ? params.frame.url : params.url)) {
        void releaseTab(attachment);
        return;
      }
      if (newDocument) attachment.mainFrameId = params.frame.id;
    }
  }
  const event = attachment.cdp?.event(source, method, params);
  if (event) send(attachment.share, { ...event, tabId: source.tabId });
});
