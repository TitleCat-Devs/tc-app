import { contextBridge, ipcRenderer } from "electron";

import {
  PANTHER_SLACK_ASK_CHANNEL,
  PANTHER_SLACK_CONTEXT_CHANNEL,
  PANTHER_SLACK_HUDDLE_CHANNEL,
  PANTHER_SLACK_OPEN_SESSION_CHANNEL,
  PANTHER_SLACK_PRESENCE_CHANNEL,
  PANTHER_SLACK_UNLINK_SESSION_CHANNEL,
  PANTHER_SLACK_VISIBLE_CHANNEL,
} from "./channels.ts";
import { installSlackScreenShare } from "./slackScreenShare.ts";

// ID-only overlay bridge for Slack web (`https://app.slack.com/*`). Never reads message text:
// only extracts channel and message timestamp IDs from URLs and container attributes so Panther
// can render inline linked-thread pills and a bottom-left icon button to add messages to a thread.

interface PresenceBadge {
  readonly badgeId: string;
  readonly action: "thread" | "public" | "checkpoint" | null;
  readonly name: string;
  readonly photo?: string;
  readonly status: "working" | "needs-you" | "idle";
  readonly statusLabel: string;
  readonly title: string;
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
const OVERLAY_ATTR = "data-panther-slack-overlay";

const SVG_NS = "http://www.w3.org/2000/svg";
const CLIENT_URL_RE = /^\/client\/([TE][A-Z0-9]+)(?:\/([CDG][A-Z0-9]+))?/;
const ARCHIVES_RE = /^\/archives\/([CDG][A-Z0-9]+)\/p(\d{1,12})(\d{6})\/?$/;
const VIRTUAL_ROW = '[data-qa="virtual-list-item"][data-item-key]';
const MESSAGE_ROW = '[data-qa="message_container"]';
const ROW_SELECTOR = `${VIRTUAL_ROW}, ${MESSAGE_ROW}`;
const EMBEDDED_CONTENT =
  'blockquote, [data-qa="message-text"], [data-qa="message_attachment"], .c-message_kit__text, .c-message_attachment, .c-unfurl';
const ROW_BOUNDARY = `${ROW_SELECTOR}, ${EMBEDDED_CONTENT}`;
const TIMESTAMP =
  '.c-timestamp, [data-qa="message_timestamp"], [data-qa="timestamp"], time[datetime]';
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

// A thread can render real reply rows inside the parent. Give each its own
// controls. Quoted messages and link previews belong to the surrounding body.
function ownsPart(row: Element, part: Element) {
  for (let parent = part.parentElement; parent && parent !== row; parent = parent.parentElement) {
    if (parent.matches(ROW_BOUNDARY)) return false;
  }
  return true;
}

function rowPart(row: Element, selector: string) {
  const first = row.querySelector(selector);
  if (!first || ownsPart(row, first)) return first;
  for (const part of row.querySelectorAll(selector)) {
    if (ownsPart(row, part)) return part;
  }
  return null;
}

function parseMessageId(row: Element, fallbackChannelId: string | null): ParsedMessageId | null {
  if (
    row.matches(VIRTUAL_ROW) &&
    (rowPart(row, MESSAGE_ROW) ||
      !rowPart(row, '[data-qa="message-text"], .c-message_kit__background'))
  ) {
    return null;
  }
  if (row.closest(EMBEDDED_CONTENT)) return null;
  const parent = row.parentElement?.closest(ROW_SELECTOR);
  const wrapper =
    parent?.matches(VIRTUAL_ROW) && rowPart(parent, MESSAGE_ROW) === row ? parent : null;
  const timestamps = [
    row.getAttribute("data-ts"),
    row.getAttribute("data-item-key"),
    wrapper?.getAttribute("data-item-key"),
  ].filter((value): value is string => !!value && SLACK_TS_RE.test(value));
  const rowTs = timestamps[0];
  if (timestamps.some((ts) => ts !== rowTs)) return null;
  const rowChannel =
    row.getAttribute("data-channel-id") ?? wrapper?.getAttribute("data-channel-id");

  let selected: ParsedMessageId | null = null;
  let conflict = false;
  for (const link of row.querySelectorAll('a[href*="/archives/"]')) {
    if (!ownsPart(row, link)) continue;
    if (
      !link.matches(TIMESTAMP) &&
      !link.parentElement?.matches(TIMESTAMP) &&
      !link.querySelector(TIMESTAMP)
    )
      continue;
    const url = URL.parse(link.getAttribute("href")!, window.location.origin);
    if (!url || url.protocol !== "https:" || !/(^|\.)slack\.com$/i.test(url.hostname)) continue;
    const match = ARCHIVES_RE.exec(url.pathname);
    if (!match) continue;
    const channelId = match[1]!;
    const ts = `${match[2]}.${match[3]}`;
    if ((rowTs && rowTs !== ts) || (rowChannel && rowChannel !== channelId)) {
      conflict = true;
      continue;
    }
    const key = `slack:${channelId}:${ts}`;
    if (selected && selected.key !== key) return null;
    const thread = url.searchParams.get("thread_ts");
    const threadTs = thread && SLACK_TS_RE.test(thread) ? thread : null;
    selected = { key, channelId, ts, threadTs };
  }
  if (selected) return selected;
  // Slack reuses virtual rows. Don't act while their own identifiers disagree.
  const channelId = rowChannel ?? fallbackChannelId;
  if (conflict || !rowTs || !channelId || !/^[CDG][A-Z0-9]+$/.test(channelId)) return null;
  return { channelId, ts: rowTs, threadTs: null, key: `slack:${channelId}:${rowTs}` };
}

function clearRow(row: Element) {
  for (const element of row.querySelectorAll(
    `[${OVERLAY_ATTR}="add-btn"], [${OVERLAY_ATTR}="presence"]`,
  )) {
    if (element.closest(`[${ROW_ATTR}]`) === row) element.remove();
  }
  row.removeAttribute(ROW_ATTR);
}

function nextMessageKey(row: Element, key: string) {
  // Slack wraps channel messages in virtual list items. Nested replies have their own siblings.
  const parent = row.parentElement?.closest(ROW_SELECTOR);
  const item = parent?.matches(VIRTUAL_ROW) && rowPart(parent, MESSAGE_ROW) === row ? parent : row;
  const next = item.nextElementSibling;
  if (!next?.matches(ROW_SELECTOR)) return null;
  const message = next.matches(VIRTUAL_ROW) ? (rowPart(next, MESSAGE_ROW) ?? next) : next;
  const nextKey = message.getAttribute(ROW_ATTR);
  return nextKey?.startsWith(key.slice(0, key.lastIndexOf(":") + 1)) ? nextKey : null;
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
const ICON_PENDING = ["M5 12h.2", "M12 12h.2", "M19 12h.2"];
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

/* Keep the sender avatar / timestamp at top-left while anchoring Add to thread at bottom-left. */
.c-message_kit__gutter__left:has(> [${OVERLAY_ATTR}="add-btn"]) {
  position: relative;
  align-self: stretch;
  align-items: flex-start;
}
[${OVERLAY_ATTR}="add-btn"] {
  position: absolute;
  left: 50%;
  bottom: 0;
  transform: translateX(-50%);
  z-index: 6;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid rgba(var(--sk_foreground_low, 209, 210, 211), 0.18);
  border-radius: 7px;
  background: rgb(var(--sk_primary_background, 26, 29, 33));
  color: #38bdf8;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition:
    opacity 110ms ease,
    background-color 110ms ease,
    border-color 110ms ease,
    color 110ms ease;
}
[${ROW_ATTR}] > [${OVERLAY_ATTR}="add-btn"] {
  left: 26px;
  bottom: 8px;
  transform: none;
}
[${OVERLAY_ATTR}="add-btn"] svg {
  flex-shrink: 0;
}
[${ROW_ATTR}]:hover .c-message_kit__gutter__left[data-panther-compact-short="true"] .c-timestamp {
  opacity: 0 !important;
}
[${ROW_ATTR}]:hover [${OVERLAY_ATTR}="add-btn"],
[${OVERLAY_ATTR}="add-btn"]:focus-visible,
[${OVERLAY_ATTR}="add-btn"][aria-busy="true"] {
  opacity: 1;
  pointer-events: auto;
}
[${OVERLAY_ATTR}="add-btn"]:hover {
  background: color-mix(in srgb, #38bdf8 16%, rgb(var(--sk_primary_background, 26, 29, 33)));
  border-color: rgba(56, 189, 248, 0.45);
  color: #7dd3fc;
}
[${OVERLAY_ATTR}="add-btn"][aria-busy="true"] {
  cursor: progress;
}
[${OVERLAY_ATTR}="add-btn"]:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 1px;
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
[${OVERLAY_ATTR}="presence"][data-options-only] {
  position: absolute;
  right: 8px;
  bottom: 0;
  z-index: 6;
  background: rgb(var(--sk_primary_background, 26, 29, 33));
  opacity: 0;
  pointer-events: none;
}
[${ROW_ATTR}]:hover [${OVERLAY_ATTR}="presence"][data-options-only],
[${OVERLAY_ATTR}="presence"][data-options-only]:is(:focus-within, :has([aria-expanded="true"])) {
  opacity: 1;
  pointer-events: auto;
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
[${OVERLAY_ATTR}="session-pill"][data-status="idle"]:not(:hover):not(:focus-visible) {
  background: transparent;
  border-color: color-mix(in srgb, currentColor 10%, transparent);
}
[${OVERLAY_ATTR}="session-pill"][data-status] {
  min-width: 0;
}
[${OVERLAY_ATTR}="session-pill"][aria-haspopup] {
  flex-shrink: 0;
  padding: 0 5px;
}
[${OVERLAY_ATTR}="avatar"] {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;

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
[${OVERLAY_ATTR}="pill-status"][data-status="working"] [${OVERLAY_ATTR}="pill-dot"] {
  color: #1d9bd1;
}
[${OVERLAY_ATTR}="pill-status"][data-status="needs-you"] [${OVERLAY_ATTR}="pill-dot"] {
  color: #e29911;
}
[${OVERLAY_ATTR}="pill-dot"] {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: currentColor;
  flex-shrink: 0;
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
  if (badge.photo && URL.parse(badge.photo)?.protocol === "https:") {
    const img = document.createElement("img");
    img.referrerPolicy = "no-referrer";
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
  getMessage: () => ParsedMessageId | null,
  onSyncPosition?: () => void,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute(OVERLAY_ATTR, "add-btn");
  const renderIdle = () => {
    button.removeAttribute("aria-busy");
    button.title =
      "Add this message and its replies to Panther. Shift-click to start a new thread.";
    button.setAttribute("aria-label", button.title);
    button.replaceChildren(createSvgIcon(ICON_ADD_TO_THREAD, 14));
  };
  renderIdle();

  let resetTimer: number | null = null;
  button.addEventListener("focus", () => onSyncPosition?.());
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!event.isTrusted) return;
    onSyncPosition?.();
    const message = getMessage();
    if (message === null) return;
    sendToHost(PANTHER_SLACK_ASK_CHANNEL, {
      type: PANTHER_SLACK_ASK_CHANNEL,
      ...(event.shiftKey ? { newThread: true } : {}),
      channelId: message.channelId,
      ts: message.ts,
      ...(message.threadTs ? { threadTs: message.threadTs } : {}),
    });
    // The guest only knows a request was sent. Panther confirms the draft attachment.
    button.setAttribute("aria-busy", "true");
    button.title = "Loading Slack conversation…";
    button.setAttribute("aria-label", button.title);
    button.replaceChildren(createSvgIcon(ICON_PENDING, 14));
    if (resetTimer !== null) window.clearTimeout(resetTimer);
    resetTimer = window.setTimeout(() => {
      resetTimer = null;
      if (button.isConnected) renderIdle();
    }, 1100);
  });
  return button;
}

function badgeLabel(badge: PresenceBadge) {
  const action =
    badge.action === "thread"
      ? "Open your thread"
      : badge.action === "public"
        ? "View read-only conversation"
        : badge.action === "checkpoint"
          ? "View shared checkpoint"
          : "No shared conversation";
  return [action, badge.name, badge.title, badge.statusLabel].join(" · ");
}

function install(): void {
  if (window !== window.top) return;
  const globalObj = globalThis as Record<string, unknown>;
  if (globalObj[INSTALL_FLAG] === true) return;
  globalObj[INSTALL_FLAG] = true;

  // oxlint-disable-next-line t3code/no-global-process-runtime -- Electron exposes the client platform in its sandboxed preload.
  if (process.platform === "darwin" && window.origin === "https://app.slack.com") {
    contextBridge.executeInMainWorld({ func: installSlackScreenShare, args: [] });
  }
  if (window.location.href === "about:blank") return;

  let lastContextKey = "";
  let lastVisibleSignature = "";
  let presenceByKey: Readonly<Record<string, ReadonlyArray<PresenceBadge>>> = {};
  const rowsByKey = new Map<string, Set<Element>>();
  const dirty = new WeakSet<Element>();
  let scanScheduled = false;
  let openPopover: {
    readonly key: string;
    readonly anchor: Element;
    readonly element: HTMLDivElement;
  } | null = null;

  const closePopover = () => {
    if (openPopover === null) return;
    openPopover.anchor.setAttribute("aria-expanded", "false");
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

  const handleBadgeClick = (
    event: MouseEvent,
    key: string,
    badge: PresenceBadge,
    anchor: Element,
    unlink = false,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    if (!event.isTrusted || !badge.action || !anchor.isConnected) return;
    const row = anchor.closest(`[${ROW_ATTR}]`);
    if (
      !row ||
      parseMessageId(row, parseUrlContext().channelId)?.key !== key ||
      !presenceByKey[key]?.some((current) => current.badgeId === badge.badgeId)
    )
      return;
    closePopover();
    const channel = unlink
      ? PANTHER_SLACK_UNLINK_SESSION_CHANNEL
      : PANTHER_SLACK_OPEN_SESSION_CHANNEL;
    sendToHost(channel, { type: channel, itemId: key, badgeId: badge.badgeId });
  };

  const populatePopover = (
    popover: HTMLDivElement,
    anchor: Element,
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

      if (badge.action) {
        const actions = document.createElement("div");
        actions.setAttribute(OVERLAY_ATTR, "popover-actions");
        const open = document.createElement("button");
        open.type = "button";
        open.setAttribute(OVERLAY_ATTR, "popover-btn");
        open.setAttribute("aria-label", badgeLabel(badge));
        open.title = badgeLabel(badge);
        open.append(
          createSvgIcon(ICON_EXTERNAL, 11),
          badge.action === "thread"
            ? "Open"
            : badge.action === "checkpoint"
              ? "Checkpoint"
              : "View",
        );
        open.addEventListener("click", (event) => handleBadgeClick(event, key, badge, anchor));
        actions.appendChild(open);

        if (badge.action === "thread") {
          const unlink = document.createElement("button");
          unlink.type = "button";
          unlink.setAttribute(OVERLAY_ATTR, "popover-btn");
          unlink.setAttribute("data-tone", "danger");
          unlink.title = `Unlink ${badge.title || "thread"}`;
          unlink.setAttribute("aria-label", unlink.title);
          unlink.appendChild(createSvgIcon(ICON_UNLINK, 13));
          unlink.addEventListener("click", (event) =>
            handleBadgeClick(event, key, badge, anchor, true),
          );
          actions.appendChild(unlink);
        }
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
    anchor.setAttribute("aria-expanded", "true");
    populatePopover(popover, anchor, key, badges);
    document.body.appendChild(popover);
    positionPopover(popover, anchor);
    openPopover = { key, anchor, element: popover };
    popover.querySelector("button")?.focus({ preventScroll: true });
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
    populatePopover(openPopover.element, openPopover.anchor, openPopover.key, badges);
    positionPopover(openPopover.element, openPopover.anchor);
  };

  const signatures = new WeakMap<Element, string>();
  const renderPresenceInto = (
    container: Element,
    key: string,
    linked: ReadonlyArray<PresenceBadge>,
    following: ReadonlyArray<PresenceBadge> | undefined,
  ): boolean => {
    const badges = following
      ? linked.filter(
          (badge) =>
            !following.some(
              (next) => next.badgeId === badge.badgeId && next.status === badge.status,
            ),
        )
      : linked;
    const optionsOnly = badges.length === 0 && linked.length > 0;
    const signature = JSON.stringify([key, badges, linked.length, optionsOnly]);
    if (signatures.get(container) === signature) return false;
    signatures.set(container, signature);
    container.replaceChildren();
    // Slack can keep the last matching row offscreen. Let each message open its own links.
    container.toggleAttribute("data-options-only", optionsOnly);
    if (!badges.length && !optionsOnly) return true;

    for (const badge of badges.slice(0, 2)) {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.setAttribute(OVERLAY_ATTR, "session-pill");
      pill.setAttribute("data-status", badge.status);
      pill.title = badgeLabel(badge);
      pill.setAttribute("aria-label", pill.title);
      pill.appendChild(buildAvatarElement(badge));

      const label = document.createElement("span");
      label.setAttribute(OVERLAY_ATTR, "pill-label");
      label.textContent = badges.length === 1 ? `${badge.name} · ${badge.title}` : badge.name;
      pill.appendChild(label);

      const status = document.createElement("span");
      status.setAttribute(OVERLAY_ATTR, "pill-status");
      status.setAttribute("data-status", badge.status);
      if (badge.status !== "idle") {
        const dot = document.createElement("span");
        dot.setAttribute(OVERLAY_ATTR, "pill-dot");
        status.appendChild(dot);
      }
      if (badges.length === 1) status.append(badge.statusLabel);
      pill.appendChild(status);
      pill.addEventListener("click", (event) => {
        if (badge.action) handleBadgeClick(event, key, badge, pill);
        else {
          event.preventDefault();
          event.stopPropagation();
          togglePopoverFor(key, pill);
        }
      });
      container.appendChild(pill);
    }
    if (optionsOnly || linked.length > 1 || linked[0]?.action === "thread") {
      const details = document.createElement("button");
      details.type = "button";
      details.setAttribute(OVERLAY_ATTR, "session-pill");
      details.setAttribute("aria-haspopup", "dialog");
      details.setAttribute("aria-expanded", "false");
      details.title =
        linked.length > 1 ? `Show all ${linked.length} linked threads` : "Thread options";
      details.setAttribute("aria-label", details.title);
      if (badges.length > 2) details.append(`+${linked.length - 2}`);
      details.appendChild(createSvgIcon(ICON_CHEVRON_DOWN, 12));
      details.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        togglePopoverFor(key, details);
      });
      container.appendChild(details);
    }
    return true;
  };

  const emitContext = () => {
    const { teamId, channelId } = parseUrlContext();
    const key = `${teamId ?? ""}:${channelId ?? ""}`;
    if (key === lastContextKey) return;
    lastContextKey = key;
    lastVisibleSignature = "";
    presenceByKey = {};
    closePopover();
    sendToHost(PANTHER_SLACK_CONTEXT_CHANNEL, {
      type: PANTHER_SLACK_CONTEXT_CHANNEL,
      teamId,
      channelId,
    });
  };

  // Slack labels its incoming invitation with this ID. Channel huddles, message links and
  // outbound invite dialogs don't have this pair of controls. Never read the invitation text.
  let ringingTeam: string | null = null;
  let previousInvite: Element | null = null;
  const reportHuddle = () => {
    const invite = document.getElementById("huddle-invite-text")?.closest(".p-huddle_invite");
    if (!invite && !previousInvite) return;
    const teamId = invite ? parseUrlContext().teamId : null;
    const enabled = (control: "join" | "declined") =>
      invite?.querySelector(
        `[data-qa="huddle_invite_${control}"]:not(:disabled, [aria-disabled="true"])`,
      );
    const ringing =
      invite &&
      !invite.closest(`${ROW_BOUNDARY}, [hidden], [aria-hidden="true"]`) &&
      enabled("join") &&
      enabled("declined");
    if (ringingTeam && (!ringing || teamId !== ringingTeam)) {
      sendToHost(PANTHER_SLACK_HUDDLE_CHANNEL, { teamId: ringingTeam, ringing: false });
      ringingTeam = null;
    }
    // A previous workspace's DOM can linger briefly after a navigation.
    if (ringing && teamId && !ringingTeam && invite !== previousInvite) {
      ringingTeam = teamId;
      sendToHost(PANTHER_SLACK_HUDDLE_CHANNEL, { teamId, ringing: true });
    }
    if (!invite || (ringing && teamId)) previousInvite = invite ?? null;
  };

  const syncAddButtonLayout = (row: Element): void => {
    const gutterLeft = rowPart(row, ".c-message_kit__gutter__left");
    if (gutterLeft === null) return;
    const button = gutterLeft.querySelector<HTMLButtonElement>(
      `:scope > [${OVERLAY_ATTR}="add-btn"]`,
    );
    if (button === null) return;
    const leftRect = gutterLeft.getBoundingClientRect();
    if (leftRect.height === 0) return;

    const presence = rowPart(row, `[${OVERLAY_ATTR}="presence"]`);
    const presenceRect =
      presence !== null &&
      !presence.hasAttribute("data-options-only") &&
      presence.childElementCount > 0
        ? presence.getBoundingClientRect()
        : null;

    let targetBottom: number | null =
      presenceRect !== null && presenceRect.height > 0 ? presenceRect.bottom : null;
    if (targetBottom === null) {
      const gutterRight = rowPart(row, ".c-message_kit__gutter__right");
      if (gutterRight !== null) {
        const rightRect = gutterRight.getBoundingClientRect();
        if (rightRect.height > 0) {
          const rightStyle = window.getComputedStyle(gutterRight);
          const rightInset =
            (Number.parseFloat(rightStyle.paddingBottom) || 0) +
            (Number.parseFloat(rightStyle.borderBottomWidth) || 0);
          targetBottom = rightRect.bottom - rightInset;
        }
      }
    }

    if (targetBottom !== null) {
      // Align Add-to-thread flush with the linked-session pill (or message bottom) despite
      // Slack's negative bottom margin on .c-message_kit__gutter__right.
      const delta = Math.round(leftRect.bottom - targetBottom);
      const clamped = Math.max(-24, Math.min(24, delta));
      button.style.bottom = `${clamped}px`;
    }

    const hasAvatar =
      gutterLeft.querySelector('img, .c-avatar, [data-qa="message_avatar"]') !== null;
    const contentHeight = targetBottom !== null ? targetBottom - leftRect.top : leftRect.height;
    if (!hasAvatar && contentHeight < 44) {
      gutterLeft.setAttribute("data-panther-compact-short", "true");
    } else {
      gutterLeft.removeAttribute("data-panther-compact-short");
    }
  };

  const ensureAddButton = (row: Element): void => {
    const host = rowPart(row, ".c-message_kit__gutter__left") ?? row;
    const existing = host.querySelector(`:scope > [${OVERLAY_ATTR}="add-btn"]`);
    if (existing !== null) return;
    // Remove any previously mounted fallback button if Slack later rendered the left gutter.
    for (const stale of row.querySelectorAll(`[${OVERLAY_ATTR}="add-btn"]`)) {
      if (ownsPart(row, stale)) stale.remove();
    }
    host.appendChild(
      createAddButton(
        () => {
          const message = parseMessageId(row, parseUrlContext().channelId);
          return message?.key === row.getAttribute(ROW_ATTR) ? message : null;
        },
        () => syncAddButtonLayout(row),
      ),
    );
  };

  const ensurePresenceContainer = (row: Element): Element => {
    const host = rowPart(row, ".c-message_kit__gutter__right") ?? row;
    let presence = host.querySelector(`:scope > [${OVERLAY_ATTR}="presence"]`);
    if (presence === null) {
      presence = document.createElement("div");
      presence.setAttribute(OVERLAY_ATTR, "presence");
      host.appendChild(presence);
    }
    return presence;
  };

  const neighborKeys = new WeakMap<Element, string | null>();
  const applyRowDecorations = (row: Element, key: string, nextKey: string | null) => {
    neighborKeys.set(row, nextKey);
    const presenceEl = ensurePresenceContainer(row);
    const badges = presenceByKey[key] ?? [];
    if (renderPresenceInto(presenceEl, key, badges, nextKey ? presenceByKey[nextKey] : undefined)) {
      syncAddButtonLayout(row);
    }
  };

  const applyAllDecorations = () => {
    for (const [key, rows] of rowsByKey) {
      for (const row of rows) {
        if (!row.isConnected) {
          rows.delete(row);
          continue;
        }
        applyRowDecorations(row, key, presenceByKey[key]?.length ? nextMessageKey(row, key) : null);
      }
      if (rows.size === 0) rowsByKey.delete(key);
    }
    refreshOpenPopover();
  };

  const scan = () => {
    scanScheduled = false;
    try {
      const previousContext = lastContextKey;
      emitContext();
      ensureStyles();
      const { channelId: urlChannelId } = parseUrlContext();
      const nextRowsByKey = new Map<string, Set<Element>>();

      for (const target of document.querySelectorAll(ROW_SELECTOR)) {
        const previous = target.getAttribute(ROW_ATTR);
        let key = previous;
        if (
          dirty.delete(target) ||
          previousContext !== lastContextKey ||
          !key ||
          !rowsByKey.get(key)?.has(target)
        ) {
          const parsed = parseMessageId(target, urlChannelId);
          if (!parsed) continue;
          key = parsed.key;
          if (previous !== key) target.setAttribute(ROW_ATTR, key);
          ensureAddButton(target);
          if (presenceByKey[key]?.length) neighborKeys.delete(target);
          else applyRowDecorations(target, key, null);
        }

        let set = nextRowsByKey.get(key);
        if (set === undefined) {
          set = new Set();
          nextRowsByKey.set(key, set);
        }
        set.add(target);
      }

      for (const [key, rows] of rowsByKey) {
        for (const row of rows) {
          if (row.getAttribute(ROW_ATTR) === key && !nextRowsByKey.get(key)?.has(row))
            clearRow(row);
        }
      }
      rowsByKey.clear();
      for (const [key, set] of nextRowsByKey) rowsByKey.set(key, set);

      // Recycled or reordered neighbors can change a clean row's last visible badge.
      for (const key of Object.keys(presenceByKey)) {
        for (const row of rowsByKey.get(key) ?? []) {
          const nextKey = nextMessageKey(row, key);
          if (neighborKeys.get(row) !== nextKey) applyRowDecorations(row, key, nextKey);
        }
      }

      if (openPopover && !openPopover.anchor.isConnected) closePopover();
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
    // A parked guest can receive the entire invitation between animation frames.
    reportHuddle();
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
      let lastHoveredRow: Element | null = null;
      window.addEventListener(
        "pointerover",
        (event) => {
          const target = event.target;
          if (!(target instanceof Element)) return;
          const row = target.closest(`[${ROW_ATTR}]`);
          if (row !== lastHoveredRow) {
            lastHoveredRow = row;
            if (row !== null) syncAddButtonLayout(row);
          }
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
        if (event.key === "Escape" && openPopover) {
          const { anchor } = openPopover;
          closePopover();
          if (anchor instanceof HTMLElement) anchor.focus({ preventScroll: true });
        }
      });
      const nav = (window as unknown as { navigation?: EventTarget }).navigation;
      nav?.addEventListener("navigatesuccess", scheduleScan);

      // Typing indicators and unrelated Slack UI update often. Only re-parse rows
      // whose identity or contents may have changed, plus any moved virtual rows.
      const inviteAttributes = ["disabled", "aria-disabled", "hidden", "aria-hidden"];
      const rowOrMarked = ROW_SELECTOR + ", [" + ROW_ATTR + "]";
      const observer = new MutationObserver((mutations) => {
        let changed = false;
        for (const { target, addedNodes, removedNodes, attributeName } of mutations) {
          if (
            !(target instanceof Element) ||
            (attributeName && inviteAttributes.includes(attributeName))
          )
            continue;
          if (target.closest("[" + OVERLAY_ATTR + "]")) continue;
          const row = target.closest(rowOrMarked);
          if (row) {
            dirty.add(row);
            changed = true;
          }
          if (row?.matches(VIRTUAL_ROW) || attributeName === "data-item-key") {
            for (const nested of (row ?? target).querySelectorAll(MESSAGE_ROW)) {
              dirty.add(nested);
              changed = true;
            }
          }
          for (const node of addedNodes) {
            if (!(node instanceof Element) || node.hasAttribute(OVERLAY_ATTR)) continue;
            if (node.matches(rowOrMarked)) {
              dirty.add(node);
              changed = true;
            }
            for (const nested of node.querySelectorAll(rowOrMarked)) {
              dirty.add(nested);
              changed = true;
            }
          }
          if (!changed) {
            for (const node of removedNodes) {
              if (
                node instanceof Element &&
                (node.matches(rowOrMarked) || node.querySelector(rowOrMarked))
              ) {
                changed = true;
                break;
              }
            }
          }
        }
        if (changed) scheduleScan();
        else reportHuddle();
      });
      if (document.body) {
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributeFilter: [
            "data-item-key",
            "data-ts",
            "data-channel-id",
            "href",
            ...inviteAttributes,
          ],
        });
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
