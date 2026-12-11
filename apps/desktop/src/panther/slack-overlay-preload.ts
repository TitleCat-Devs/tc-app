import { ipcRenderer } from "electron";

import {
  PANTHER_SLACK_ASK_CHANNEL,
  PANTHER_SLACK_CONTEXT_CHANNEL,
  PANTHER_SLACK_OPEN_SESSION_CHANNEL,
  PANTHER_SLACK_PRESENCE_CHANNEL,
  PANTHER_SLACK_SELECT_CHANNEL,
  PANTHER_SLACK_SELECTED_CHANNEL,
  PANTHER_SLACK_VISIBLE_CHANNEL,
} from "./channels.ts";

// ID-only overlay bridge for Slack web (`https://app.slack.com/*`). Never reads message text:
// only extracts channel and message timestamp IDs from URLs and container attributes so Panther
// can render teammate presence badges, hover "Ask agent", and Cmd/Ctrl-click selection.

interface PresenceBadge {
  readonly owner: string;
  readonly name: string;
  readonly photo?: string;
  readonly status: "working" | "needs-you" | "idle";
  readonly statusLabel: string;
  readonly title: string;
  readonly mine: boolean;
  readonly environmentId?: string | null;
  readonly threadId?: string | null;
}

interface ParsedMessageId {
  readonly channelId: string;
  readonly ts: string;
  readonly threadTs: string | null;
  readonly key: string;
}

const INSTALL_FLAG = "__pantherSlackOverlayInstalled";
const STYLE_ID = "panther-slack-overlay-style";
const ROW_ATTR = "data-panther-slack-key";
const CHANNEL_ATTR = "data-panther-slack-channel";
const TS_ATTR = "data-panther-slack-ts";
const THREAD_TS_ATTR = "data-panther-slack-thread-ts";
const SELECTED_ATTR = "data-panther-slack-selected";
const OVERLAY_ATTR = "data-panther-slack-overlay";

const CLIENT_URL_RE = /^\/client\/([TE][A-Z0-9]+)(?:\/([CDG][A-Z0-9]+))?/;
const ARCHIVES_RE = /\/archives\/([CDG][A-Z0-9]+)\/p(\d{1,12})(\d{6})/;
const SLACK_TS_RE = /^(\d{1,12}\.\d{6})$/;

const INTERACTIVE_SELECTOR =
  'a, button, input, textarea, select, [contenteditable="true"], [role="button"], [role="link"], [data-panther-slack-overlay]';

// oxlint-disable-next-line t3code/no-global-process-runtime -- Electron exposes process.platform in sandboxed preloads.
const isMac = process.platform === "darwin";

function sendToHost(channel: string, payload: unknown): void {
  try {
    ipcRenderer.sendToHost(channel, payload);
  } catch {
    // Ignore when running inside a non-webview child popup window.
  }
}

function parseUrlContext(): { readonly teamId: string | null; readonly channelId: string | null } {
  try {
    const match = CLIENT_URL_RE.exec(window.location.pathname);
    return {
      teamId: match?.[1] ?? null,
      channelId: match?.[2] ?? null,
    };
  } catch {
    return { teamId: null, channelId: null };
  }
}

function parseMessageId(row: Element, fallbackChannelId: string | null): ParsedMessageId | null {
  try {
    const permalink = row.querySelector<HTMLAnchorElement>('a[href*="/archives/"]');
    const href = permalink?.getAttribute("href");
    if (href) {
      const match = ARCHIVES_RE.exec(href);
      if (match?.[1] && match[2] && match[3]) {
        const channelId = match[1];
        const ts = `${match[2]}.${match[3]}`;
        const parsedUrl = URL.parse(href, window.location.origin);
        const rawThreadTs = parsedUrl?.searchParams.get("thread_ts") ?? null;
        const threadTs = rawThreadTs && SLACK_TS_RE.test(rawThreadTs) ? rawThreadTs : null;
        return { channelId, ts, threadTs, key: `slack:${channelId}:${ts}` };
      }
    }
    if (fallbackChannelId === null) return null;
    const itemKey = row.getAttribute("data-item-key") ?? row.getAttribute("data-ts");
    if (itemKey === null) return null;
    const tsMatch = SLACK_TS_RE.exec(itemKey.trim());
    if (tsMatch === null) return null;
    // Skip dividers, headers, and spacers that reuse virtual-list-item without message content.
    if (
      row.getAttribute("data-qa") === "virtual-list-item" &&
      row.querySelector(
        '[data-qa="message_container"], [data-qa="message-text"], .c-message_kit__background',
      ) === null
    ) {
      return null;
    }
    const ts = tsMatch[1]!;
    return {
      channelId: fallbackChannelId,
      ts,
      threadTs: null,
      key: `slack:${fallbackChannelId}:${ts}`,
    };
  } catch {
    return null;
  }
}

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID) !== null) return;
  const target = document.head ?? document.documentElement;
  if (!target) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
[${ROW_ATTR}] {
  position: relative;
}
[${ROW_ATTR}][${SELECTED_ATTR}="true"] {
  box-shadow: inset 2px 0 0 #3b82f6, inset 0 0 0 1px rgba(59, 130, 246, 0.35);
  background-color: rgba(59, 130, 246, 0.07) !important;
  border-radius: 6px;
}
[${OVERLAY_ATTR}="tray"] {
  position: absolute;
  right: 14px;
  bottom: 4px;
  z-index: 20;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
[${OVERLAY_ATTR}="presence"] {
  display: inline-flex;
  align-items: center;
  pointer-events: auto;
}
[${OVERLAY_ATTR}="presence"]:empty {
  display: none;
}
[${OVERLAY_ATTR}="avatar"] {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  margin-left: -4px;
  padding: 0;
  border: 1.5px solid rgba(255, 255, 255, 0.9);
  border-radius: 9999px;
  background: #334155;
  color: #f8fafc;
  font-size: 9px;
  font-weight: 600;
  line-height: 1;
  text-transform: uppercase;
  overflow: visible;
  cursor: default;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
}
[${OVERLAY_ATTR}="avatar"]:first-child {
  margin-left: 0;
}
[${OVERLAY_ATTR}="avatar"][data-clickable="true"] {
  cursor: pointer;
}
[${OVERLAY_ATTR}="avatar"] img {
  width: 100%;
  height: 100%;
  border-radius: 9999px;
  object-fit: cover;
  display: block;
}
[${OVERLAY_ATTR}="dot"] {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  border: 1px solid rgba(255, 255, 255, 0.95);
}
[${OVERLAY_ATTR}="dot"][data-status="working"] {
  background: #3b82f6;
}
[${OVERLAY_ATTR}="dot"][data-status="needs-you"] {
  background: #f59e0b;
}
[${OVERLAY_ATTR}="more"] {
  margin-left: 3px;
  font-size: 10px;
  font-weight: 600;
  color: #64748b;
  background: rgba(255, 255, 255, 0.85);
  border-radius: 9999px;
  padding: 0 4px;
  line-height: 16px;
}
[${OVERLAY_ATTR}="ask"] {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border: 1px solid rgba(128, 128, 128, 0.28);
  border-radius: 9999px;
  background: rgba(24, 24, 27, 0.84);
  color: #fafafa;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity 110ms ease, background-color 110ms ease;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.16);
}
[${OVERLAY_ATTR}="ask"]:hover {
  background: rgba(24, 24, 27, 0.96);
}
[${ROW_ATTR}]:hover [${OVERLAY_ATTR}="ask"],
[${ROW_ATTR}]:focus-within [${OVERLAY_ATTR}="ask"],
[${OVERLAY_ATTR}="ask"]:focus-visible {
  opacity: 1;
  pointer-events: auto;
}
`;
  target.appendChild(style);
}

function createOverlayTray(
  channelId: string,
  ts: string,
  threadTs: string | null,
): HTMLSpanElement {
  const tray = document.createElement("span");
  tray.setAttribute(OVERLAY_ATTR, "tray");

  const presence = document.createElement("span");
  presence.setAttribute(OVERLAY_ATTR, "presence");
  tray.appendChild(presence);

  const ask = document.createElement("button");
  ask.type = "button";
  ask.setAttribute(OVERLAY_ATTR, "ask");
  ask.setAttribute("aria-label", "Ask agent about this message");
  ask.textContent = "Ask agent";
  ask.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    sendToHost(PANTHER_SLACK_ASK_CHANNEL, {
      type: PANTHER_SLACK_ASK_CHANNEL,
      channelId,
      ts,
      ...(threadTs ? { threadTs } : {}),
    });
  });
  tray.appendChild(ask);
  return tray;
}

function renderPresenceInto(container: Element, badges: ReadonlyArray<PresenceBadge>): void {
  const signature = badges
    .map((b) => `${b.owner}:${b.status}:${b.title}:${b.photo ?? ""}:${b.threadId ?? ""}`)
    .join("|");
  if (container.getAttribute("data-panther-sig") === signature) return;
  container.setAttribute("data-panther-sig", signature);
  container.replaceChildren();
  if (badges.length === 0) return;

  const shown = badges.slice(0, 4);
  for (const badge of shown) {
    const clickable =
      badge.mine && typeof badge.environmentId === "string" && typeof badge.threadId === "string";
    const chip = document.createElement(clickable ? "button" : "span");
    if (chip instanceof HTMLButtonElement) chip.type = "button";
    chip.setAttribute(OVERLAY_ATTR, "avatar");
    chip.title = `${badge.name} (${badge.statusLabel}): ${badge.title}`;
    if (clickable) {
      chip.setAttribute("data-clickable", "true");
      chip.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        sendToHost(PANTHER_SLACK_OPEN_SESSION_CHANNEL, {
          type: PANTHER_SLACK_OPEN_SESSION_CHANNEL,
          environmentId: badge.environmentId,
          threadId: badge.threadId,
        });
      });
    }
    if (badge.photo) {
      const img = document.createElement("img");
      img.src = badge.photo;
      img.alt = "";
      img.addEventListener("error", () => {
        img.remove();
        chip.insertBefore(document.createTextNode(badge.name.slice(0, 1) || "?"), chip.firstChild);
      });
      chip.appendChild(img);
    } else {
      chip.appendChild(document.createTextNode(badge.name.slice(0, 1) || "?"));
    }
    if (badge.status !== "idle") {
      const dot = document.createElement("span");
      dot.setAttribute(OVERLAY_ATTR, "dot");
      dot.setAttribute("data-status", badge.status);
      chip.appendChild(dot);
    }
    container.appendChild(chip);
  }
  if (badges.length > shown.length) {
    const more = document.createElement("span");
    more.setAttribute(OVERLAY_ATTR, "more");
    more.textContent = `+${badges.length - shown.length}`;
    container.appendChild(more);
  }
}

function install(): void {
  if (window !== window.top) return;
  const globalObj = globalThis as Record<string, unknown>;
  if (globalObj[INSTALL_FLAG] === true) return;
  globalObj[INSTALL_FLAG] = true;

  let lastContextKey = "";
  let lastVisibleSignature = "";
  let presenceByKey: Readonly<Record<string, ReadonlyArray<PresenceBadge>>> = {};
  let selectedKeys = new Set<string>();
  const rowsByKey = new Map<string, Set<Element>>();
  let scanScheduled = false;

  const emitContext = () => {
    const { teamId, channelId } = parseUrlContext();
    const key = `${teamId ?? ""}:${channelId ?? ""}`;
    if (key === lastContextKey) return;
    lastContextKey = key;
    sendToHost(PANTHER_SLACK_CONTEXT_CHANNEL, {
      type: PANTHER_SLACK_CONTEXT_CHANNEL,
      teamId,
      channelId,
    });
  };

  const applyRowDecorations = (row: Element, key: string) => {
    const isSelected = selectedKeys.has(key);
    if (isSelected) row.setAttribute(SELECTED_ATTR, "true");
    else row.removeAttribute(SELECTED_ATTR);

    const presenceEl = row.querySelector(
      `:scope > [${OVERLAY_ATTR}="tray"] > [${OVERLAY_ATTR}="presence"]`,
    );
    if (presenceEl !== null) {
      const badges = presenceByKey[key] ?? [];
      renderPresenceInto(presenceEl, badges);
    }
  };

  const applyAllDecorations = () => {
    for (const [key, rows] of rowsByKey) {
      for (const row of rows) {
        if (!row.isConnected) {
          rows.delete(row);
          continue;
        }
        applyRowDecorations(row, key);
      }
      if (rows.size === 0) rowsByKey.delete(key);
    }
  };

  const scan = () => {
    scanScheduled = false;
    try {
      emitContext();
      ensureStyles();
      const { channelId: urlChannelId } = parseUrlContext();
      const candidates = document.querySelectorAll(
        '[data-qa="virtual-list-item"][data-item-key], [data-qa="message_container"]',
      );
      const nextRowsByKey = new Map<string, Set<Element>>();

      for (const candidate of candidates) {
        // Avoid nesting overlays on both virtual-list-item and its inner message_container.
        if (
          candidate.getAttribute("data-qa") === "message_container" &&
          candidate.closest('[data-qa="virtual-list-item"][data-item-key]') !== null
        ) {
          continue;
        }
        const parsed = parseMessageId(candidate, urlChannelId);
        if (parsed === null) continue;

        const target =
          candidate.querySelector<Element>('[data-qa="message_container"]') ?? candidate;
        const previousKey = target.getAttribute(ROW_ATTR);
        const previousThreadTs = target.getAttribute(THREAD_TS_ATTR);
        if (previousKey !== parsed.key || previousThreadTs !== (parsed.threadTs ?? "")) {
          target.setAttribute(ROW_ATTR, parsed.key);
          target.setAttribute(CHANNEL_ATTR, parsed.channelId);
          target.setAttribute(TS_ATTR, parsed.ts);
          target.setAttribute(THREAD_TS_ATTR, parsed.threadTs ?? "");
          const oldTray = target.querySelector(`:scope > [${OVERLAY_ATTR}="tray"]`);
          oldTray?.remove();
          target.appendChild(createOverlayTray(parsed.channelId, parsed.ts, parsed.threadTs));
        } else if (target.querySelector(`:scope > [${OVERLAY_ATTR}="tray"]`) === null) {
          target.appendChild(createOverlayTray(parsed.channelId, parsed.ts, parsed.threadTs));
        }

        let set = nextRowsByKey.get(parsed.key);
        if (set === undefined) {
          set = new Set();
          nextRowsByKey.set(parsed.key, set);
        }
        set.add(target);
        applyRowDecorations(target, parsed.key);
      }

      rowsByKey.clear();
      for (const [key, set] of nextRowsByKey) rowsByKey.set(key, set);

      const visibleKeys = [...rowsByKey.keys()].sort();
      const signature = visibleKeys.join(",");
      if (signature !== lastVisibleSignature) {
        lastVisibleSignature = signature;
        sendToHost(PANTHER_SLACK_VISIBLE_CHANNEL, {
          type: PANTHER_SLACK_VISIBLE_CHANNEL,
          keys: visibleKeys,
        });
      }
    } catch {
      // Fail silently if Slack's DOM changes so Slack itself never breaks.
    }
  };

  const scheduleScan = () => {
    if (scanScheduled) return;
    scanScheduled = true;
    window.requestAnimationFrame(scan);
  };

  ipcRenderer.on(PANTHER_SLACK_PRESENCE_CHANNEL, (_event, payload: unknown) => {
    try {
      if (typeof payload !== "object" || payload === null || !("items" in payload)) return;
      const items = (payload as { items?: unknown }).items;
      if (typeof items !== "object" || items === null) return;
      presenceByKey = items as Readonly<Record<string, ReadonlyArray<PresenceBadge>>>;
      applyAllDecorations();
    } catch {
      // Ignore malformed host payloads.
    }
  });

  ipcRenderer.on(PANTHER_SLACK_SELECTED_CHANNEL, (_event, payload: unknown) => {
    try {
      if (typeof payload !== "object" || payload === null || !("keys" in payload)) return;
      const keys = (payload as { keys?: unknown }).keys;
      if (!Array.isArray(keys)) return;
      selectedKeys = new Set(keys.filter((key): key is string => typeof key === "string"));
      applyAllDecorations();
    } catch {
      // Ignore malformed host payloads.
    }
  });

  const onDocumentClick = (event: MouseEvent) => {
    try {
      const isMod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!isMod || event.altKey || event.shiftKey || event.button !== 0) return;
      if (!(event.target instanceof Element)) return;
      // Leave Cmd/Ctrl-clicks on links, buttons, and inputs alone so Slack works normally.
      if (event.target.closest(INTERACTIVE_SELECTOR) !== null) return;
      const row = event.target.closest(`[${ROW_ATTR}]`);
      if (row === null) return;
      const channelId = row.getAttribute(CHANNEL_ATTR);
      const ts = row.getAttribute(TS_ATTR);
      const threadTs = row.getAttribute(THREAD_TS_ATTR) || null;
      if (!channelId || !ts) return;
      event.preventDefault();
      event.stopPropagation();
      sendToHost(PANTHER_SLACK_SELECT_CHANNEL, {
        type: PANTHER_SLACK_SELECT_CHANNEL,
        channelId,
        ts,
        ...(threadTs ? { threadTs } : {}),
      });
    } catch {
      // Never interfere with clicks if DOM lookup fails.
    }
  };

  const start = () => {
    try {
      document.addEventListener("click", onDocumentClick, true);
      window.addEventListener("popstate", scheduleScan);
      window.addEventListener("hashchange", scheduleScan);
      const nav = (window as unknown as { navigation?: EventTarget }).navigation;
      nav?.addEventListener("navigatesuccess", scheduleScan);

      const observer = new MutationObserver(scheduleScan);
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
      }
      scheduleScan();
    } catch {
      // Fail silently on unexpected document state.
    }
  };

  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
}

install();
