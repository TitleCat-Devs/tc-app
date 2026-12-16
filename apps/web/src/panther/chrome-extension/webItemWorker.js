/* global chrome */
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import {
  CHROME_TITLECAT_SESSION_CHANGED,
  getChromeTitlecatAccessToken,
  getChromeTitlecatSession,
} from "./chromeTitlecatAccount";
import { capturePageUrl } from "./captureUrl";
import { isChromeTabThread } from "./runtime";
import {
  acceptsItemKey,
  chromeItemAccount,
  chromeItemQueryPath,
  chromeWorkSites,
  isLinkedPublication,
  slackProfilePhoto,
} from "./webItems";

const scriptId = "panther-work-items";
const scopes = new Map();
const refreshAfter = 18_000;
const shortcutLifetime = 60_000;
const accountChanges = new BroadcastChannel(CHROME_TITLECAT_SESSION_CHANGED);

function refresh(clear = true) {
  scopes.clear();
  void chrome.tabs.query({}).then((tabs) => {
    for (const { id } of tabs)
      if (id !== undefined)
        void chrome.tabs
          .sendMessage(id, { type: "pantherRefreshItemSessions", clear })
          .catch(() => undefined);
  });
}

accountChanges.addEventListener("message", () => refresh());
chrome.tabs.onRemoved.addListener((tabId) => scopes.delete(tabId));

async function setupSites() {
  const { origins = [] } = await chrome.permissions.getAll();
  const matches = chromeWorkSites.filter(
    (origin) => origins.includes(origin) || origins.includes("https://*/*"),
  );
  const [registered] = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
  if (!matches.length) {
    if (registered) await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
    return;
  }
  const script = { id: scriptId, js: ["workspace-content.js"], matches, runAt: "document_idle" };
  if (registered) await chrome.scripting.updateContentScripts([script]);
  else await chrome.scripting.registerContentScripts([script]);
}

let setup = Promise.resolve();
function configureSites(inject = false) {
  setup = setup.catch(() => undefined).then(setupSites);
  if (!inject) return;
  return setup.then(async () => {
    const [script] = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
    if (!script) return;
    const tabs = await chrome.tabs.query({ url: script.matches });
    await Promise.all(
      tabs.map(({ id }) =>
        chrome.scripting
          .executeScript({
            target: { tabId: id },
            files: script.js,
          })
          .catch(() => undefined),
      ),
    );
  });
}

chrome.runtime.onInstalled.addListener(() => configureSites(true)?.catch(() => undefined));
chrome.permissions.onAdded.addListener(() => configureSites(true)?.catch(() => undefined));
chrome.permissions.onRemoved.addListener(() => {
  configureSites();
  refresh();
});

export function invalidateChromeItemSessions(clear = false) {
  refresh(clear);
}

export async function querySiteSessions(sender, message) {
  const page = capturePageUrl(sender.url);
  if (
    !page ||
    !Array.isArray(message.keys) ||
    message.keys.length > 50 ||
    !message.keys.every((key) => acceptsItemKey(page, key))
  )
    return null;
  const keys = [...new Set(message.keys)];
  if (!keys.length) return { items: {} };
  const account = chromeItemAccount(page, message.account);
  if (page.hostname === "mail.google.com" && !account) return { items: {} };
  if (
    page.hostname !== TITLECAT_ADMIN_HOSTNAME &&
    !(await chrome.permissions.contains({ origins: [page.origin + "/*"] }))
  )
    return null;
  const profile = await getChromeTitlecatSession();
  if (!profile?.records) return { items: {} };
  const tabId = sender.tab.id;
  const previous = scopes.get(tabId);
  const scope =
    previous?.profile === profile.id && previous.document === sender.documentId
      ? previous
      : { profile: profile.id, document: sender.documentId, results: new Map() };
  scopes.set(tabId, scope);
  const items = Object.create(null);
  const pending = keys.filter((key) => {
    const hit = scope.results.get(key);
    if (!hit || hit.refresh <= Date.now() || hit.account !== account) return true;
    items[key] = hit.shortcuts;
    return false;
  });
  if (!pending.length) return shortcutDisplay(items);
  const send = async (rejected) => {
    const token = await getChromeTitlecatAccessToken(profile.id, rejected);
    if (!token) return null;
    const response = await fetch(
      `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin${chromeItemQueryPath}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ keys: pending, ...(account ? { account } : {}) }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    return { token, response };
  };
  let reply = await send();
  if (reply?.response.status === 401) reply = await send(reply.token);
  if (!reply?.response.ok) return null;
  const { items: batches } = await reply.response.json();
  if (scopes.get(tabId) !== scope || (await getChromeTitlecatSession())?.id !== profile.id)
    return null;
  for (const key of pending) {
    const sessions = Array.isArray(batches?.[key]) ? batches[key] : [];
    const shortcuts = sessions.flatMap((session) => {
      if (!session || typeof session !== "object") return [];
      const owned = session.mine === true && isChromeTabThread(session);
      const publication = isLinkedPublication(session.publication) ? session.publication : null;
      if (
        (!owned && !publication) ||
        typeof session.name !== "string" ||
        typeof session.title !== "string"
      )
        return [];
      const status = ["working", "needs-you", "done", "idle"].includes(session.status)
        ? session.status
        : session.active === true
          ? "working"
          : "idle";
      return [
        {
          shortcut: crypto.randomUUID(),
          name: session.name.slice(0, 100),
          title: session.title.slice(0, 200),
          active: session.active === true,
          status,
          photo: slackProfilePhoto(session.photo),
          ...(owned ? { environmentId: session.environmentId, threadId: session.threadId } : {}),
          ...(publication ? { publication } : {}),
        },
      ];
    });
    if (scope.results.size >= 300) scope.results.delete(scope.results.keys().next().value);
    const now = Date.now();
    scope.results.set(key, {
      account,
      shortcuts,
      refresh: now + refreshAfter,
      expires: now + shortcutLifetime,
    });
    items[key] = shortcuts;
  }
  return shortcutDisplay(items);
}

function shortcutDisplay(items) {
  return {
    items: Object.fromEntries(
      Object.entries(items).map(([key, shortcuts]) => [
        key,
        shortcuts.map(({ shortcut, name, title, active, status, photo }) => ({
          shortcut,
          name,
          title,
          active,
          status,
          photo,
        })),
      ]),
    ),
  };
}

export function siteSessionTarget(sender, message) {
  const page = capturePageUrl(sender.url);
  const scope = scopes.get(sender.tab.id);
  if (!page || !acceptsItemKey(page, message.key) || !scope || scope.document !== sender.documentId)
    return null;
  const hit = scope.results.get(message.key);
  if (!hit || hit.expires <= Date.now() || hit.account !== chromeItemAccount(page, message.account))
    return null;
  const target = hit.shortcuts.find(({ shortcut }) => shortcut === message.shortcut);
  return target ? { ...target, profile: scope.profile } : null;
}
