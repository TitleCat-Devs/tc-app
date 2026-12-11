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
// can render inline linked-thread pills and a native-feeling "Add to thread" toolbar action.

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
const ACTIONS_SELECTOR = '[data-qa="message_actions"], .c-message_actions__container';

const SVG_NS = "http://www.w3.org/2000/svg";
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

function readRowMessageId(row: Element | null): ParsedMessageId | null {
  if (row === null) return null;
  const key = row.getAttribute(ROW_ATTR);
  const channelId = row.getAttribute(CHANNEL_ATTR);
  const ts = row.getAttribute(TS_ATTR);
  if (!key || !channelId || !ts) return null;
  const rawThreadTs = row.getAttribute(THREAD_TS_ATTR);
  return {
    key,
    channelId,
    ts,
    threadTs: rawThreadTs && rawThreadTs.length > 0 ? rawThreadTs : null,
  };
}

function createSvgIcon(
  paths: ReadonlyArray<string>,
  size: number,
  strokeWidth = 1.9,
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", String(strokeWidth));
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

const ICON_ADD_TO_THREAD = [
  "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  "M12 7v6",
  "M9 10h6",
];
const ICON_CHECK = ["M20 6 9 17l-5-5"];
const ICON_THREAD_SPARK = [
  "M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z",
];
const ICON_CHEVRON_DOWN = ["m6 9 6 6 6-6"];
const ICON_EXTERNAL = [
  "M15 3h6v6",
  "M10 14 21 3",
  "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
];
const ICON_UNLINK = [
  "m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71",
  "m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71",
  "m8 2 0 3",
  "m2 8 3 0",
  "m16 19 0 3",
  "m19 16 3 0",
];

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

/* Align Panther's sibling action pill cleanly to the left of Slack's native hover action bar. */
[data-qa="message_actions"]:has(> [${OVERLAY_ATTR}="toolbar-wrap"]),
.c-message_actions__container:has(> [${OVERLAY_ATTR}="toolbar-wrap"]) {
  display: inline-flex !important;
  align-items: center;
  gap: 6px;
}
[${OVERLAY_ATTR}="toolbar-wrap"] {
  order: -1;
  display: inline-flex;
  align-items: center;
  height: 36px;
  padding: 3px;
  border-radius: 10px;
  border: 1px solid rgba(var(--sk_foreground_low, 209, 210, 211), 0.16);
  background: rgb(var(--sk_primary_background, 26, 29, 33));
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12), 0 4px 12px rgba(0, 0, 0, 0.18);
  pointer-events: auto;
  flex-shrink: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
[${OVERLAY_ATTR}="toolbar-wrap"][data-inline="true"] {
  height: auto;
  padding: 0 5px 0 0;
  margin-right: 2px;
  border: 0;
  border-right: 1px solid rgba(var(--sk_foreground_low, 209, 210, 211), 0.16);
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}
[${OVERLAY_ATTR}="toolbar-btn"] {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: rgb(var(--sk_primary_foreground, 209, 210, 211));
  font-size: 12px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}
[${OVERLAY_ATTR}="toolbar-btn"][data-compact="icon"] {
  width: 28px;
  padding: 0;
  justify-content: center;
}
[${OVERLAY_ATTR}="toolbar-btn"] svg {
  color: #38bdf8;
  flex-shrink: 0;
}
[${OVERLAY_ATTR}="toolbar-btn"]:hover {
  background: rgba(56, 189, 248, 0.14);
  color: #7dd3fc;
}
[${OVERLAY_ATTR}="toolbar-btn"][data-added="true"] {
  background: rgba(34, 197, 94, 0.14);
  color: #4ade80;
}
[${OVERLAY_ATTR}="toolbar-btn"][data-added="true"] svg {
  color: #4ade80;
}
[${OVERLAY_ATTR}="toolbar-btn"]:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 1px;
}

/* Fallback hover button only if Slack's native action bar isn't mounted inside the row. */
[${OVERLAY_ATTR}="fallback-ask"] {
  position: absolute;
  top: 4px;
  right: 16px;
  z-index: 15;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border: 1px solid rgba(var(--sk_foreground_low, 209, 210, 211), 0.16);
  border-radius: 8px;
  background: rgb(var(--sk_primary_background, 26, 29, 33));
  color: rgb(var(--sk_primary_foreground, 209, 210, 211));
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.16);
  transition: opacity 110ms ease, background-color 110ms ease, color 110ms ease;
}
[${OVERLAY_ATTR}="fallback-ask"] svg {
  color: #38bdf8;
  flex-shrink: 0;
}
[${OVERLAY_ATTR}="fallback-ask"]:hover {
  background: rgba(56, 189, 248, 0.16);
  color: #7dd3fc;
}
[${ROW_ATTR}]:hover:not(:has([${OVERLAY_ATTR}="toolbar-wrap"])) > [${OVERLAY_ATTR}="fallback-ask"],
[${OVERLAY_ATTR}="fallback-ask"]:focus-visible {
  opacity: 1;
  pointer-events: auto;
}
[${ROW_ATTR}]:has([${OVERLAY_ATTR}="toolbar-wrap"]) > [${OVERLAY_ATTR}="fallback-ask"] {
  display: none;
}

/* Inline linked-thread footer aligned with the message body and reactions. */
[${OVERLAY_ATTR}="presence"] {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 5px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
[${OVERLAY_ATTR}="presence"]:empty {
  display: none;
}
[${OVERLAY_ATTR}="session-pill"] {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  max-width: 100%;
  padding: 0 8px 0 6px;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
  background: color-mix(in srgb, currentColor 6%, transparent);
  color: inherit;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition: background-color 110ms ease, border-color 110ms ease;
}
[${OVERLAY_ATTR}="session-pill"]:hover {
  background: color-mix(in srgb, currentColor 11%, transparent);
  border-color: color-mix(in srgb, currentColor 24%, transparent);
}
[${OVERLAY_ATTR}="session-pill"]:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 1px;
}
[${OVERLAY_ATTR}="session-pill"][data-status="working"] {
  background: rgba(29, 155, 209, 0.13);
  border-color: rgba(56, 189, 248, 0.34);
}
[${OVERLAY_ATTR}="session-pill"][data-status="working"]:hover {
  background: rgba(29, 155, 209, 0.2);
  border-color: rgba(56, 189, 248, 0.48);
}
[${OVERLAY_ATTR}="session-pill"][data-status="needs-you"] {
  background: rgba(245, 158, 11, 0.13);
  border-color: rgba(251, 191, 36, 0.36);
}
[${OVERLAY_ATTR}="session-pill"][data-status="needs-you"]:hover {
  background: rgba(245, 158, 11, 0.2);
  border-color: rgba(251, 191, 36, 0.5);
}
[${OVERLAY_ATTR}="pill-icon"] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: #60a5fa;
}
[${OVERLAY_ATTR}="session-pill"][data-status="working"] [${OVERLAY_ATTR}="pill-icon"] {
  color: #38bdf8;
}
[${OVERLAY_ATTR}="session-pill"][data-status="needs-you"] [${OVERLAY_ATTR}="pill-icon"] {
  color: #fbbf24;
}
[${OVERLAY_ATTR}="avatar-stack"] {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}
[${OVERLAY_ATTR}="avatar"] {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-left: -4px;
  padding: 0;
  border: 1.5px solid rgb(var(--sk_primary_background, 26, 29, 33));
  border-radius: 9999px;
  background: #334155;
  color: #f8fafc;
  font-size: 9px;
  font-weight: 600;
  line-height: 1;
  text-transform: uppercase;
  overflow: visible;
  flex-shrink: 0;
}
[${OVERLAY_ATTR}="avatar"]:first-child {
  margin-left: 0;
}
[${OVERLAY_ATTR}="avatar"][data-size="md"] {
  width: 24px;
  height: 24px;
  font-size: 11px;
  border-color: color-mix(in srgb, currentColor 12%, transparent);
}
[${OVERLAY_ATTR}="avatar"] img {
  width: 100%;
  height: 100%;
  border-radius: 9999px;
  object-fit: cover;
  display: block;
}
[${OVERLAY_ATTR}="pill-label"] {
  min-width: 0;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
[${OVERLAY_ATTR}="pill-status"] {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
}
[${OVERLAY_ATTR}="pill-status"][data-status="working"] {
  color: #38bdf8;
}
[${OVERLAY_ATTR}="pill-status"][data-status="needs-you"] {
  color: #fbbf24;
}
[${OVERLAY_ATTR}="pill-dot"] {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: currentColor;
  flex-shrink: 0;
}
[${OVERLAY_ATTR}="pill-chevron"] {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  opacity: 0.55;
  margin-left: -1px;
}

/* Linked threads popover anchored cleanly above/below the inline session pill. */
[${OVERLAY_ATTR}="popover"] {
  position: fixed;
  z-index: 99999;
  width: 300px;
  max-width: calc(100vw - 24px);
  padding: 8px;
  border: 1px solid rgba(var(--sk_foreground_low, 209, 210, 211), 0.16);
  border-radius: 12px;
  background: rgb(var(--sk_primary_background, 24, 24, 27));
  color: rgb(var(--sk_primary_foreground, 244, 244, 245));
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.38), 0 2px 6px rgba(0, 0, 0, 0.2);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 12px;
  line-height: 1.35;
}
[${OVERLAY_ATTR}="popover-heading"] {
  margin: 0 0 6px;
  padding: 2px 4px 0;
  font-size: 11px;
  font-weight: 600;
  opacity: 0.6;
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
  padding: 6px 7px;
  border-radius: 8px;
  background: color-mix(in srgb, currentColor 5%, transparent);
}
[${OVERLAY_ATTR}="popover-info"] {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
[${OVERLAY_ATTR}="popover-title"] {
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
[${OVERLAY_ATTR}="popover-meta"] {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  opacity: 0.65;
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
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid color-mix(in srgb, currentColor 15%, transparent);
  border-radius: 7px;
  background: color-mix(in srgb, currentColor 5%, transparent);
  color: inherit;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition: background-color 100ms ease, border-color 100ms ease;
}
[${OVERLAY_ATTR}="popover-btn"]:hover {
  background: color-mix(in srgb, currentColor 12%, transparent);
}
[${OVERLAY_ATTR}="popover-btn"][data-tone="danger"] {
  color: #f87171;
  border-color: rgba(248, 113, 113, 0.28);
  background: rgba(239, 68, 68, 0.1);
}
[${OVERLAY_ATTR}="popover-btn"][data-tone="danger"]:hover {
  background: rgba(239, 68, 68, 0.2);
}
`;
  target.appendChild(style);
}

function buildAvatarElement(badge: PresenceBadge, size: "sm" | "md" = "sm"): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(OVERLAY_ATTR, "avatar");
  if (size === "md") chip.setAttribute("data-size", "md");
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
  return chip;
}

function createAddButton(
  overlayKind: "toolbar-btn" | "fallback-ask",
  getMessage: () => ParsedMessageId | null,
  labelMode: "full" | "short" | "icon" = "full",
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute(OVERLAY_ATTR, overlayKind);
  button.setAttribute("aria-label", "Add message to thread");
  if (labelMode === "icon") {
    button.setAttribute("data-compact", "icon");
    button.title = "Add to thread";
  }

  const idleText = labelMode === "full" ? "Add to thread" : labelMode === "short" ? "Add" : "";
  const renderIdle = () => {
    button.removeAttribute("data-added");
    if (idleText) {
      button.replaceChildren(
        createSvgIcon(ICON_ADD_TO_THREAD, 14),
        document.createTextNode(idleText),
      );
    } else {
      button.replaceChildren(createSvgIcon(ICON_ADD_TO_THREAD, 15));
    }
  };
  renderIdle();

  let resetTimer: number | null = null;
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const message = getMessage();
    if (message === null) return;
    sendToHost(PANTHER_SLACK_ASK_CHANNEL, {
      type: PANTHER_SLACK_ASK_CHANNEL,
      channelId: message.channelId,
      ts: message.ts,
      ...(message.threadTs ? { threadTs: message.threadTs } : {}),
    });
    button.setAttribute("data-added", "true");
    if (labelMode === "icon") {
      button.replaceChildren(createSvgIcon(ICON_CHECK, 15));
    } else {
      button.replaceChildren(createSvgIcon(ICON_CHECK, 14), document.createTextNode("Added"));
    }
    if (resetTimer !== null) window.clearTimeout(resetTimer);
    resetTimer = window.setTimeout(() => {
      resetTimer = null;
      if (button.isConnected) renderIdle();
    }, 1100);
  });
  return button;
}

function aggregateStatus(badges: ReadonlyArray<PresenceBadge>): "working" | "needs-you" | "idle" {
  if (badges.some((badge) => badge.status === "needs-you")) return "needs-you";
  if (badges.some((badge) => badge.status === "working")) return "working";
  return "idle";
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
  let hoveredRow: Element | null = null;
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
    const left = Math.max(margin, Math.min(window.innerWidth - popRect.width - margin, rect.left));
    const fitsBelow = rect.bottom + popRect.height + 8 <= window.innerHeight - margin;
    const top = fitsBelow ? rect.bottom + 6 : Math.max(margin, rect.top - popRect.height - 6);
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

      row.appendChild(buildAvatarElement(badge, "md"));

      const info = document.createElement("div");
      info.setAttribute(OVERLAY_ATTR, "popover-info");
      const title = document.createElement("span");
      title.setAttribute(OVERLAY_ATTR, "popover-title");
      title.textContent = badge.title || "Untitled thread";
      const meta = document.createElement("span");
      meta.setAttribute(OVERLAY_ATTR, "popover-meta");
      if (badge.status !== "idle") {
        const dot = document.createElement("span");
        dot.setAttribute(OVERLAY_ATTR, "pill-dot");
        dot.style.color = badge.status === "needs-you" ? "#fbbf24" : "#38bdf8";
        meta.appendChild(dot);
      }
      meta.appendChild(document.createTextNode(`${badge.name} · ${badge.statusLabel}`));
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
        openBtn.appendChild(createSvgIcon(ICON_EXTERNAL, 11));
        openBtn.appendChild(document.createTextNode("Open"));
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
        unlinkBtn.setAttribute("aria-label", `Unlink ${badge.title || "thread"}`);
        unlinkBtn.appendChild(createSvgIcon(ICON_UNLINK, 11));
        unlinkBtn.appendChild(document.createTextNode("Unlink"));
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

    const status = aggregateStatus(badges);
    const pill = document.createElement("button");
    pill.type = "button";
    pill.setAttribute(OVERLAY_ATTR, "session-pill");
    if (status !== "idle") pill.setAttribute("data-status", status);

    const primary = badges[0]!;
    const labelText =
      badges.length === 1 ? primary.title || "Linked thread" : `${badges.length} linked threads`;
    const activeStatusText =
      status === "needs-you"
        ? "Needs you"
        : status === "working"
          ? badges.length === 1
            ? "Working"
            : `${badges.filter((b) => b.status === "working").length} working`
          : null;

    pill.setAttribute(
      "aria-label",
      badges.length === 1
        ? `Linked thread: ${labelText} (${primary.statusLabel})`
        : `${badges.length} linked threads`,
    );

    const iconWrap = document.createElement("span");
    iconWrap.setAttribute(OVERLAY_ATTR, "pill-icon");
    iconWrap.appendChild(createSvgIcon(ICON_THREAD_SPARK, 12, 2));
    pill.appendChild(iconWrap);

    const avatars = document.createElement("span");
    avatars.setAttribute(OVERLAY_ATTR, "avatar-stack");
    for (const badge of badges.slice(0, 3)) {
      avatars.appendChild(buildAvatarElement(badge, "sm"));
    }
    pill.appendChild(avatars);

    const label = document.createElement("span");
    label.setAttribute(OVERLAY_ATTR, "pill-label");
    label.textContent = labelText;
    pill.appendChild(label);

    if (activeStatusText !== null) {
      const statusEl = document.createElement("span");
      statusEl.setAttribute(OVERLAY_ATTR, "pill-status");
      statusEl.setAttribute("data-status", status);
      const dot = document.createElement("span");
      dot.setAttribute(OVERLAY_ATTR, "pill-dot");
      statusEl.appendChild(dot);
      statusEl.appendChild(document.createTextNode(activeStatusText));
      pill.appendChild(statusEl);
    }

    const chevron = document.createElement("span");
    chevron.setAttribute(OVERLAY_ATTR, "pill-chevron");
    chevron.appendChild(createSvgIcon(ICON_CHEVRON_DOWN, 11, 2));
    pill.appendChild(chevron);

    pill.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      togglePopoverFor(key, pill);
    });

    container.appendChild(pill);
  };

  const ensureToolbarButton = (
    actionsContainer: Element,
    owningRow: Element | null,
    resolveMessage: () => ParsedMessageId | null,
  ) => {
    if (actionsContainer.querySelector(`:scope > [${OVERLAY_ATTR}="toolbar-wrap"]`) !== null) {
      return;
    }
    const containerStyle = window.getComputedStyle(actionsContainer);
    const hasOwnSurface =
      (containerStyle.backgroundColor !== "rgba(0, 0, 0, 0)" &&
        containerStyle.backgroundColor !== "transparent") ||
      Number.parseFloat(containerStyle.borderTopWidth) > 0;
    const group = actionsContainer.querySelector<HTMLElement>(
      '.c-message_actions__group, [role="group"]',
    );
    const groupStyle = group ? window.getComputedStyle(group) : null;
    const rowWidth =
      (owningRow instanceof HTMLElement ? owningRow.clientWidth : 0) ||
      actionsContainer.parentElement?.clientWidth ||
      window.innerWidth;
    const labelMode: "full" | "short" | "icon" =
      rowWidth >= 500 ? "full" : rowWidth >= 420 ? "short" : "icon";

    const wrap = document.createElement("div");
    wrap.setAttribute(OVERLAY_ATTR, "toolbar-wrap");
    if (hasOwnSurface) {
      wrap.setAttribute("data-inline", "true");
    } else if (group && groupStyle) {
      if (group.offsetHeight >= 28 && group.offsetHeight <= 44) {
        wrap.style.height = `${group.offsetHeight}px`;
      }
      if (groupStyle.borderRadius && groupStyle.borderRadius !== "0px") {
        wrap.style.borderRadius = groupStyle.borderRadius;
      }
    }
    wrap.appendChild(createAddButton("toolbar-btn", resolveMessage, labelMode));
    actionsContainer.appendChild(wrap);
  };

  const attachToolbarButtons = () => {
    const containers = document.querySelectorAll(ACTIONS_SELECTOR);
    for (const container of containers) {
      const owningRow =
        container.closest(`[${ROW_ATTR}]`) ??
        container.closest('[data-qa="virtual-list-item"]')?.querySelector(`[${ROW_ATTR}]`) ??
        null;
      ensureToolbarButton(
        container,
        owningRow,
        () => readRowMessageId(owningRow) ?? readRowMessageId(hoveredRow),
      );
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

  const ensurePresenceContainer = (row: Element): Element => {
    const host = row.querySelector(".c-message_kit__gutter__right") ?? row;
    let presence = host.querySelector(`:scope > [${OVERLAY_ATTR}="presence"]`);
    if (presence === null) {
      presence = document.createElement("div");
      presence.setAttribute(OVERLAY_ATTR, "presence");
      host.appendChild(presence);
    }
    return presence;
  };

  const applyRowDecorations = (row: Element, key: string) => {
    const presenceEl = ensurePresenceContainer(row);
    const badges = presenceByKey[key] ?? [];
    renderPresenceInto(presenceEl, key, badges);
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
          target.querySelector(`:scope > [${OVERLAY_ATTR}="fallback-ask"]`)?.remove();
          target.appendChild(createAddButton("fallback-ask", () => readRowMessageId(target)));
        } else if (target.querySelector(`:scope > [${OVERLAY_ATTR}="fallback-ask"]`) === null) {
          target.appendChild(createAddButton("fallback-ask", () => readRowMessageId(target)));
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

      attachToolbarButtons();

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
        "mouseover",
        (event) => {
          const target = event.target;
          if (!(target instanceof Element)) return;
          const row = target.closest(`[${ROW_ATTR}]`);
          if (row !== null) hoveredRow = row;
        },
        true,
      );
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
