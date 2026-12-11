import { ipcRenderer } from "electron";

import {
  PANTHER_SLACK_ASK_CHANNEL,
  PANTHER_SLACK_CONTEXT_CHANNEL,
  PANTHER_SLACK_OPEN_SESSION_CHANNEL,
  PANTHER_SLACK_PRESENCE_CHANNEL,
  PANTHER_SLACK_UNLINK_SESSION_CHANNEL,
  PANTHER_SLACK_VISIBLE_CHANNEL,
} from "./channels.ts";

// ID-only overlay bridge for Slack web (`https://app.slack.com/*`). Never reads message text:
// only extracts channel and message timestamp IDs from URLs and container attributes so Panther
// can render teammate presence badges, unlink sessions, and hover "Add to thread".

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
const OVERLAY_ATTR = "data-panther-slack-overlay";

const CLIENT_URL_RE = /^\/client\/([TE][A-Z0-9]+)(?:\/([CDG][A-Z0-9]+))?/;
const ARCHIVES_RE = /\/archives\/([CDG][A-Z0-9]+)\/p(\d{1,12})(\d{6})/;
const SLACK_TS_RE = /^(\d{1,12}\.\d{6})$/;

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
  cursor: pointer;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
}
[${OVERLAY_ATTR}="avatar"]:first-child {
  margin-left: 0;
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
  cursor: pointer;
  border: 0;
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
[${OVERLAY_ATTR}="popover"] {
  position: fixed;
  z-index: 99999;
  width: 272px;
  max-width: calc(100vw - 24px);
  padding: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  background: #18181b;
  color: #f4f4f5;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.42);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 12px;
  line-height: 1.35;
}
[${OVERLAY_ATTR}="popover-heading"] {
  margin: 0 0 6px;
  padding: 0 4px;
  font-size: 11px;
  font-weight: 600;
  color: #a1a1aa;
}
[${OVERLAY_ATTR}="popover-list"] {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 240px;
  overflow-y: auto;
}
[${OVERLAY_ATTR}="popover-row"] {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px;
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.04);
}
[${OVERLAY_ATTR}="popover-info"] {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
[${OVERLAY_ATTR}="popover-title"] {
  font-size: 12px;
  font-weight: 500;
  color: #fafafa;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
[${OVERLAY_ATTR}="popover-meta"] {
  font-size: 11px;
  color: #a1a1aa;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
[${OVERLAY_ATTR}="popover-actions"] {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
[${OVERLAY_ATTR}="popover-btn"] {
  height: 24px;
  padding: 0 7px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  color: #e4e4e7;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
}
[${OVERLAY_ATTR}="popover-btn"]:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}
[${OVERLAY_ATTR}="popover-btn"][data-tone="danger"] {
  color: #fca5a5;
  border-color: rgba(248, 113, 113, 0.25);
  background: rgba(239, 68, 68, 0.1);
}
[${OVERLAY_ATTR}="popover-btn"][data-tone="danger"]:hover {
  background: rgba(239, 68, 68, 0.22);
  color: #fecaca;
}
`;
  target.appendChild(style);
}

function buildAvatarElement(badge: PresenceBadge, tag: "button" | "span"): HTMLElement {
  const chip = document.createElement(tag);
  if (chip instanceof HTMLButtonElement) chip.type = "button";
  chip.setAttribute(OVERLAY_ATTR, "avatar");
  chip.title = `${badge.name} (${badge.statusLabel}): ${badge.title}`;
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
  return chip;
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
  ask.setAttribute("aria-label", "Add message to thread");
  ask.textContent = "Add to thread";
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

function install(): void {
  if (window !== window.top) return;
  const globalObj = globalThis as Record<string, unknown>;
  if (globalObj[INSTALL_FLAG] === true) return;
  globalObj[INSTALL_FLAG] = true;

  let lastContextKey = "";
  let lastVisibleSignature = "";
  let presenceByKey: Readonly<Record<string, ReadonlyArray<PresenceBadge>>> = {};
  const rowsByKey = new Map<string, Set<Element>>();
  let scanScheduled = false;
  let openPopover: {
    readonly key: string;
    readonly anchor: Element;
    readonly element: HTMLDivElement;
  } | null = null;

  const closePopover = () => {
    if (openPopover === null) return;
    openPopover.element.remove();
    openPopover = null;
  };

  const positionPopover = (popover: HTMLDivElement, anchor: Element) => {
    const rect = anchor.getBoundingClientRect();
    const popRect = popover.getBoundingClientRect();
    const margin = 12;
    const left = Math.max(
      margin,
      Math.min(window.innerWidth - popRect.width - margin, rect.right - popRect.width),
    );
    const fitsAbove = rect.top - popRect.height - 8 >= margin;
    const top = fitsAbove
      ? rect.top - popRect.height - 6
      : Math.min(window.innerHeight - popRect.height - margin, rect.bottom + 6);
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  };

  const populatePopover = (
    popover: HTMLDivElement,
    key: string,
    badges: ReadonlyArray<PresenceBadge>,
  ) => {
    popover.replaceChildren();
    const heading = document.createElement("p");
    heading.setAttribute(OVERLAY_ATTR, "popover-heading");
    heading.textContent = badges.length === 1 ? "Linked thread" : "Linked threads";
    popover.appendChild(heading);

    const list = document.createElement("div");
    list.setAttribute(OVERLAY_ATTR, "popover-list");

    for (const badge of badges) {
      const row = document.createElement("div");
      row.setAttribute(OVERLAY_ATTR, "popover-row");

      row.appendChild(buildAvatarElement(badge, "span"));

      const info = document.createElement("div");
      info.setAttribute(OVERLAY_ATTR, "popover-info");
      const title = document.createElement("span");
      title.setAttribute(OVERLAY_ATTR, "popover-title");
      title.textContent = badge.title || "Untitled thread";
      const meta = document.createElement("span");
      meta.setAttribute(OVERLAY_ATTR, "popover-meta");
      meta.textContent = `${badge.name} · ${badge.statusLabel}`;
      info.appendChild(title);
      info.appendChild(meta);
      row.appendChild(info);

      if (
        badge.mine &&
        typeof badge.environmentId === "string" &&
        typeof badge.threadId === "string"
      ) {
        const environmentId = badge.environmentId;
        const threadId = badge.threadId;
        const actions = document.createElement("div");
        actions.setAttribute(OVERLAY_ATTR, "popover-actions");

        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.setAttribute(OVERLAY_ATTR, "popover-btn");
        openBtn.textContent = "Open";
        openBtn.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          closePopover();
          sendToHost(PANTHER_SLACK_OPEN_SESSION_CHANNEL, {
            type: PANTHER_SLACK_OPEN_SESSION_CHANNEL,
            environmentId,
            threadId,
          });
        });
        actions.appendChild(openBtn);

        const unlinkBtn = document.createElement("button");
        unlinkBtn.type = "button";
        unlinkBtn.setAttribute(OVERLAY_ATTR, "popover-btn");
        unlinkBtn.setAttribute("data-tone", "danger");
        unlinkBtn.textContent = "Unlink";
        unlinkBtn.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          sendToHost(PANTHER_SLACK_UNLINK_SESSION_CHANNEL, {
            type: PANTHER_SLACK_UNLINK_SESSION_CHANNEL,
            itemId: key,
            environmentId,
            threadId,
          });
        });
        actions.appendChild(unlinkBtn);
        row.appendChild(actions);
      }

      list.appendChild(row);
    }

    popover.appendChild(list);
  };

  const togglePopoverFor = (key: string, anchor: Element) => {
    if (openPopover !== null && openPopover.key === key && openPopover.anchor === anchor) {
      closePopover();
      return;
    }
    closePopover();
    const badges = presenceByKey[key] ?? [];
    if (badges.length === 0 || !document.body) return;
    const popover = document.createElement("div");
    popover.setAttribute(OVERLAY_ATTR, "popover");
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", "Linked threads");
    popover.addEventListener("click", (event) => event.stopPropagation());
    populatePopover(popover, key, badges);
    document.body.appendChild(popover);
    positionPopover(popover, anchor);
    openPopover = { key, anchor, element: popover };
  };

  const refreshOpenPopover = () => {
    if (openPopover === null) return;
    if (!openPopover.anchor.isConnected) {
      closePopover();
      return;
    }
    const badges = presenceByKey[openPopover.key] ?? [];
    if (badges.length === 0) {
      closePopover();
      return;
    }
    populatePopover(openPopover.element, openPopover.key, badges);
    positionPopover(openPopover.element, openPopover.anchor);
  };

  const renderPresenceInto = (
    container: Element,
    key: string,
    badges: ReadonlyArray<PresenceBadge>,
  ): void => {
    const signature = badges
      .map((b) => `${b.owner}:${b.status}:${b.title}:${b.photo ?? ""}:${b.threadId ?? ""}`)
      .join("|");
    if (container.getAttribute("data-panther-sig") === signature) return;
    container.setAttribute("data-panther-sig", signature);
    container.replaceChildren();
    if (badges.length === 0) return;

    const shown = badges.slice(0, 4);
    for (const badge of shown) {
      const chip = buildAvatarElement(badge, "button");
      chip.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        togglePopoverFor(key, container);
      });
      container.appendChild(chip);
    }
    if (badges.length > shown.length) {
      const more = document.createElement("button");
      more.type = "button";
      more.setAttribute(OVERLAY_ATTR, "more");
      more.textContent = `+${badges.length - shown.length}`;
      more.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        togglePopoverFor(key, container);
      });
      container.appendChild(more);
    }
  };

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
    const presenceEl = row.querySelector(
      `:scope > [${OVERLAY_ATTR}="tray"] > [${OVERLAY_ATTR}="presence"]`,
    );
    if (presenceEl !== null) {
      const badges = presenceByKey[key] ?? [];
      renderPresenceInto(presenceEl, key, badges);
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
    refreshOpenPopover();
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

  const start = () => {
    try {
      window.addEventListener("popstate", scheduleScan);
      window.addEventListener("hashchange", scheduleScan);
      window.addEventListener("resize", closePopover);
      window.addEventListener(
        "scroll",
        (event) => {
          if (openPopover === null) return;
          const target = event.target;
          if (target instanceof Node && openPopover.element.contains(target)) return;
          closePopover();
        },
        true,
      );
      window.addEventListener("click", (event) => {
        if (openPopover === null) return;
        const target = event.target;
        if (target instanceof Node && openPopover.element.contains(target)) return;
        closePopover();
      });
      window.addEventListener("keydown", (event) => {
        if (event.key === "Escape") closePopover();
      });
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
