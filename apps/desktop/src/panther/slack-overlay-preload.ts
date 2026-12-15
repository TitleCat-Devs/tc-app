import { ADD_TO_THREAD_TOOLTIP } from "@t3tools/shared/panther/addToThread";
import { addToThreadIcon, createSvgIcon } from "./overlayIcon.ts";
import { contextBridge, ipcRenderer } from "electron";

import {
  PANTHER_SLACK_ASK_CHANNEL,
  PANTHER_SLACK_CONTEXT_CHANNEL,
  PANTHER_SLACK_HUDDLE_CHANNEL,
  PANTHER_SLACK_OPEN_SESSION_CHANNEL,
  PANTHER_SLACK_PRESENCE_CHANNEL,
  PANTHER_SLACK_UNLINK_SESSION_CHANNEL,
  PANTHER_SLACK_UNREAD_CHANNEL,
  PANTHER_SLACK_VISIBLE_CHANNEL,
} from "./channels.ts";
import { installSlackHuddleLayout } from "./slackHuddleLayout.ts";
import { installSlackHuddleTitle } from "./slackHuddleTitle.ts";
import { installSlackScreenShare } from "./slackScreenShare.ts";

// Only Slack's message IDs cross to Panther. Never inspect a message's text.

interface PresenceBadge {
  readonly badgeId: string;
  readonly action: "thread" | "public" | "checkpoint";
  readonly name: string;
  readonly photo?: string;
  readonly status: "working" | "needs-you" | "idle" | "done";
  readonly statusLabel: string;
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

const CLIENT_URL_RE = /^\/client\/([TE][A-Z0-9]+)(?:\/([CDG][A-Z0-9]+))?/;
const ARCHIVES_RE = /^\/archives\/([CDG][A-Z0-9]+)\/p(\d{1,12})(\d{6})\/?$/;
const VIRTUAL_ROW = '[data-qa="virtual-list-item"][data-item-key]';
const MESSAGE_ROW = '[data-qa="message_container"], [data-msg-ts][data-msg-channel-id]';
const ROW_SELECTOR = `${VIRTUAL_ROW}, ${MESSAGE_ROW}`;
// Slack also uses .c-message_actions__container for file and image actions.
const MESSAGE_ACTIONS =
  '[data-qa="message-actions"], .c-message__actions .c-message_actions__group, [data-qa="message_actions"]';
const PLACEHOLDER =
  '[data-qa-placeholder="true"], [data-qa-unprocessed="true"], [data-qa="privacy-reveal-overlay"], .c-message_kit__tombstone, .c-message__body--tombstone';
const EMBEDDED_CONTENT =
  'blockquote, [data-qa="message-text"], [data-qa="message_attachment"], .c-message_kit__text, .c-message_kit__attachments, .c-message_attachment, .c-unfurl';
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
  if (row.closest(EMBEDDED_CONTENT) || row.matches(PLACEHOLDER) || rowPart(row, PLACEHOLDER))
    return null;
  const parent = row.parentElement?.closest(ROW_SELECTOR);
  const wrapper =
    parent?.matches(VIRTUAL_ROW) && rowPart(parent, MESSAGE_ROW) === row ? parent : null;
  const timestamps = [
    row.getAttribute("data-msg-ts"),
    row.getAttribute("data-ts"),
    row.getAttribute("data-item-key"),
    wrapper?.getAttribute("data-item-key"),
  ].filter((value): value is string => !!value && SLACK_TS_RE.test(value));
  const rowTs = timestamps[0];
  if (timestamps.some((ts) => ts !== rowTs)) return null;
  const channels = [
    row.getAttribute("data-msg-channel-id"),
    row.getAttribute("data-channel-id"),
    wrapper?.getAttribute("data-channel-id"),
  ].filter((value): value is string => !!value);
  const rowChannel = channels[0];
  if (channels.some((channel) => channel !== rowChannel)) return null;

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
  // Slack reuses virtual rows. Don't act while their own identifiers disagree.
  if (conflict) return null;
  if (selected) return selected;
  const channelId = rowChannel ?? fallbackChannelId;
  if (!rowTs || !channelId || !/^[CDG][A-Z0-9]+$/.test(channelId)) return null;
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

[${OVERLAY_ATTR}="add-btn"] {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
[${OVERLAY_ATTR}="add-btn"]:hover {
  background: color-mix(in srgb, currentColor 9%, transparent);
}
[${OVERLAY_ATTR}="add-btn"][aria-busy="true"] {
  cursor: progress;
}
[${OVERLAY_ATTR}="add-btn"]:focus-visible {
  outline: 2px solid rgb(var(--sk_highlight, 29, 155, 209));
  outline-offset: -2px;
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
  outline: 2px solid currentColor;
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
[${OVERLAY_ATTR}="pill-status"][data-status="done"] {
  color: color-mix(in srgb, currentColor 32%, #16a34a);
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
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: min(348px, calc(100vw - 24px));
  max-height: calc(100vh - 24px);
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
  font-size: 12px;
  font-weight: 600;
  opacity: 0.8;
}
[${OVERLAY_ATTR}="popover-list"] {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 240px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scroll-padding-block: 6px;
}
[${OVERLAY_ATTR}="popover-row"] {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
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
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
  overflow: hidden;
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
  height: 28px;
  padding: 0 8px;
  border: 1px solid color-mix(in srgb, currentColor 15%, transparent);
  border-radius: 7px;
  background: color-mix(in srgb, currentColor 5%, transparent);
  color: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition: background-color 100ms ease, border-color 100ms ease;
}
[${OVERLAY_ATTR}="popover-btn"]:hover {
  background: color-mix(in srgb, currentColor 12%, transparent);
}
[${OVERLAY_ATTR}="popover-btn"]:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 1px;
}
[${OVERLAY_ATTR}="popover-btn"][data-tone="danger"] {
  color: color-mix(in srgb, currentColor 42%, #dc2626);
  border-color: rgba(248, 113, 113, 0.28);
  background: rgba(239, 68, 68, 0.1);
}
[${OVERLAY_ATTR}="popover-btn"][data-tone="danger"]:hover {
  background: rgba(239, 68, 68, 0.2);
}
@media (max-width: 319px) {
  [${OVERLAY_ATTR}="popover-row"] > [${OVERLAY_ATTR}="avatar"] { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  [${OVERLAY_ATTR}="popover-btn"], [${OVERLAY_ATTR}="session-pill"] { transition: none; }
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

function createAddButton(getMessage: () => ParsedMessageId | null): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute(OVERLAY_ATTR, "add-btn");
  button.className = "c-button-unstyled c-message_actions__button";
  button.setAttribute("data-stringify-ignore", "true");
  const renderIdle = () => {
    button.removeAttribute("aria-busy");
    button.title = ADD_TO_THREAD_TOOLTIP;
    button.setAttribute("aria-label", button.title);
    button.replaceChildren(addToThreadIcon(18));
  };
  renderIdle();

  let resetTimer: number | null = null;
  button.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
  });
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!event.isTrusted || !button.isConnected) return;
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
        : "View shared checkpoint";
  return [action, badge.name, badge.statusLabel].filter(Boolean).join(" · ");
}

function buildStatus(badge: PresenceBadge) {
  const status = document.createElement("span");
  status.setAttribute(OVERLAY_ATTR, "pill-status");
  status.setAttribute("data-status", badge.status);
  if (badge.status !== "idle") {
    const dot = document.createElement("span");
    dot.setAttribute(OVERLAY_ATTR, "pill-dot");
    status.appendChild(dot);
  }
  status.append(badge.statusLabel);
  return status;
}

function install(): void {
  if (window !== window.top) return;
  const globalObj = globalThis as Record<string, unknown>;
  if (globalObj[INSTALL_FLAG] === true) return;
  globalObj[INSTALL_FLAG] = true;

  if (window.origin === "https://app.slack.com") {
    if (window.opener) {
      installSlackHuddleTitle();
      installSlackHuddleLayout();
    }
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Electron exposes the client platform in its sandboxed preload.
    if (process.platform === "darwin") {
      contextBridge.executeInMainWorld({ func: installSlackScreenShare, args: [] });
    }
  }
  if (window.location.href === "about:blank") return;

  let lastContextKey = "";
  let lastVisibleSignature = "";
  let presenceByKey: Record<string, ReadonlyArray<PresenceBadge>> = {};
  const rowsByKey = new Map<string, Set<Element>>();
  const inView = new WeakSet<Element>();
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

  const signatures = new WeakMap<Element, string>();
  const populatePopover = (
    popover: HTMLDivElement,
    anchor: Element,
    key: string,
    badges: ReadonlyArray<PresenceBadge>,
  ) => {
    // Unrelated presence updates must not replace the focused button.
    const signature = JSON.stringify(badges);
    if (signatures.get(popover) === signature) return;
    signatures.set(popover, signature);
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
      title.textContent = badge.name;
      info.appendChild(title);
      if (badge.statusLabel) info.appendChild(buildStatus(badge));
      row.appendChild(info);

      const actions = document.createElement("div");
      actions.setAttribute(OVERLAY_ATTR, "popover-actions");
      const open = document.createElement("button");
      open.type = "button";
      open.setAttribute(OVERLAY_ATTR, "popover-btn");
      open.setAttribute("aria-label", badgeLabel(badge));
      open.title = badgeLabel(badge);
      open.append(
        createSvgIcon(ICON_EXTERNAL, 11),
        badge.action === "thread" ? "Open" : badge.action === "checkpoint" ? "Checkpoint" : "View",
      );
      open.addEventListener("click", (event) => handleBadgeClick(event, key, badge, anchor));
      actions.appendChild(open);

      if (badge.action === "thread") {
        const unlink = document.createElement("button");
        unlink.type = "button";
        unlink.setAttribute(OVERLAY_ATTR, "popover-btn");
        unlink.setAttribute("data-tone", "danger");
        unlink.title = "Unlink your thread";
        unlink.setAttribute("aria-label", unlink.title);
        unlink.appendChild(createSvgIcon(ICON_UNLINK, 13));
        unlink.addEventListener("click", (event) =>
          handleBadgeClick(event, key, badge, anchor, true),
        );
        actions.appendChild(unlink);
      }
      row.appendChild(actions);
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
    popover.tabIndex = -1;
    popover.addEventListener("click", (event) => event.stopPropagation());
    popover.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      closePopover();
      if (anchor instanceof HTMLElement) anchor.focus({ preventScroll: true });
    });
    popover.addEventListener("focusout", (event) => {
      const next = event.relatedTarget;
      if (next instanceof Node && !popover.contains(next) && !anchor.contains(next)) closePopover();
    });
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

  const renderPresenceInto = (
    container: Element,
    key: string,
    linked: ReadonlyArray<PresenceBadge>,
    following: ReadonlyArray<PresenceBadge> | undefined,
  ) => {
    const badges = following
      ? linked.filter(
          (badge) =>
            !following.some(
              (next) => next.badgeId === badge.badgeId && next.status === badge.status,
            ),
        )
      : linked;
    const optionsOnly = badges.length === 0;
    const signature = JSON.stringify([key, badges, linked.length, optionsOnly]);
    if (signatures.get(container) === signature) return;
    signatures.set(container, signature);
    container.replaceChildren();
    // Slack can keep the last matching row offscreen. Let each message open its own links.
    container.toggleAttribute("data-options-only", optionsOnly);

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
      label.textContent = badge.name;
      pill.appendChild(label);

      if (badge.statusLabel) pill.appendChild(buildStatus(badge));
      pill.addEventListener("click", (event) => handleBadgeClick(event, key, badge, pill));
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

  // A hidden webview can stop painting. Watch Slack's own navigation markers
  // independently of message rendering, and send only changes to the unread bit.
  const unreadMarkers = [
    "p-channel_sidebar__channel--unread",
    "p-channel_sidebar__channel--has-badge",
    "p-channel_sidebar__link--unread",
    "p-channel_sidebar__link--has-badge",
    "p-channel_sidebar__section_heading--unreads",
    "p-tab_rail__button__icon_inner--badge-notch",
  ].map((name) => document.getElementsByClassName(name));
  let lastUnreadTeam: string | null = null;
  let hadUnread = false;
  const reportUnread = () => {
    const { teamId } = parseUrlContext();
    const unread = !!teamId && unreadMarkers.some((markers) => markers.length > 0);
    if (teamId === lastUnreadTeam && unread === hadUnread) return;
    lastUnreadTeam = teamId;
    hadUnread = unread;
    if (teamId) sendToHost(PANTHER_SLACK_UNREAD_CHANNEL, { teamId, unread });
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

  const reportVisible = (selected?: string) => {
    const keys: string[] = [];
    for (const [key, rows] of rowsByKey) {
      if (!viewport || Array.from(rows).some((row) => inView.has(row))) keys.push(key);
    }
    keys.sort();
    // A user can activate a just-mounted toolbar before the first intersection callback.
    if (selected && !keys.includes(selected)) keys.unshift(selected);
    const signature = keys.join(",");
    if (signature === lastVisibleSignature) return;
    lastVisibleSignature = signature;
    sendToHost(PANTHER_SLACK_VISIBLE_CHANNEL, {
      type: PANTHER_SLACK_VISIBLE_CHANNEL,
      ...parseUrlContext(),
      keys,
    });
  };
  const viewport =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver((entries) => {
          for (const { target, isIntersecting } of entries) {
            if (isIntersecting) inView.add(target);
            else inView.delete(target);
          }
          reportVisible();
        });

  const buttonOwners = new WeakMap<Element, Element>();
  const ensureAddButton = (row: Element, key: string): void => {
    const host = rowPart(row, MESSAGE_ACTIONS);
    const existing = rowPart(row, `[${OVERLAY_ATTR}="add-btn"]`);
    if (existing && existing === host?.firstElementChild && buttonOwners.get(existing) === row)
      return;
    existing?.remove();
    if (!host) return;
    const button = createAddButton(() => {
      if (button.parentElement !== host || !row.contains(host)) return null;
      const message = parseMessageId(row, parseUrlContext().channelId);
      if (message?.key !== key || row.getAttribute(ROW_ATTR) !== key) return null;
      reportVisible(key);
      return message;
    });
    buttonOwners.set(button, row);
    host.prepend(button);
  };

  const ensurePresenceContainer = (row: Element): Element => {
    const host = rowPart(row, ".c-message_kit__gutter__right") ?? row;
    let presence = host.querySelector(`:scope > [${OVERLAY_ATTR}="presence"]`);
    if (presence === null) {
      presence = document.createElement("div");
      presence.setAttribute(OVERLAY_ATTR, "presence");
      presence.setAttribute("data-stringify-ignore", "true");
      host.appendChild(presence);
    }
    return presence;
  };

  const neighborKeys = new WeakMap<Element, string | null>();
  const applyRowDecorations = (row: Element, key: string, nextKey: string | null) => {
    neighborKeys.set(row, nextKey);
    const badges = presenceByKey[key];
    if (!badges?.length) {
      rowPart(row, `[${OVERLAY_ATTR}="presence"]`)?.remove();
      return;
    }
    renderPresenceInto(
      ensurePresenceContainer(row),
      key,
      badges,
      nextKey ? presenceByKey[nextKey] : undefined,
    );
  };

  const applyAllDecorations = () => {
    for (const [key, rows] of rowsByKey) {
      for (const row of rows) {
        if (!row.isConnected) continue;
        applyRowDecorations(row, key, presenceByKey[key]?.length ? nextMessageKey(row, key) : null);
      }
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
          if (previous !== key) {
            if (previous) clearRow(target);
            target.setAttribute(ROW_ATTR, key);
          }
          viewport?.observe(target);
          ensureAddButton(target, key);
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
          if (row.getAttribute(ROW_ATTR) === key && !nextRowsByKey.get(key)?.has(row)) {
            viewport?.unobserve(row);
            inView.delete(row);
            clearRow(row);
          }
        }
      }
      rowsByKey.clear();
      for (const [key, set] of nextRowsByKey) rowsByKey.set(key, set);

      // Recycled or reordered neighbors can change a clean row's last visible badge.
      for (const key of Object.keys(presenceByKey)) {
        const rows = rowsByKey.get(key);
        if (!rows) {
          delete presenceByKey[key];
          continue;
        }
        for (const row of rows) {
          const nextKey = nextMessageKey(row, key);
          if (neighborKeys.get(row) !== nextKey) applyRowDecorations(row, key, nextKey);
        }
      }

      if (openPopover && !openPopover.anchor.isConnected) closePopover();
      reportVisible();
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
      const { teamId, channelId } = parseUrlContext();
      if (
        !teamId ||
        !("teamId" in payload) ||
        payload.teamId !== teamId ||
        !("channelId" in payload) ||
        payload.channelId !== channelId
      )
        return;
      const { items } = payload;
      if (typeof items !== "object" || items === null) return;
      // Discard late replies for retired rows, even if Slack later recycles them.
      presenceByKey = Object.fromEntries(
        Object.entries(items).filter(([key]) => rowsByKey.has(key)),
      );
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
      const nav = (window as unknown as { navigation?: EventTarget }).navigation;
      nav?.addEventListener("navigatesuccess", scheduleScan);

      // Typing indicators and unrelated Slack UI update often. Only re-parse rows
      // whose identity or contents may have changed, plus any moved virtual rows.
      const inviteAttributes = ["disabled", "aria-disabled", "hidden", "aria-hidden"];
      const rowOrMarked = ROW_SELECTOR + ", [" + ROW_ATTR + "]";
      const observer = new MutationObserver((mutations) => {
        let changed = false;
        let checkUnread = false;
        const navigation =
          ".p-channel_sidebar, .p-tab_rail, .p-channel_sidebar__channel, .p-channel_sidebar__link";
        for (const { target, addedNodes, removedNodes, attributeName } of mutations) {
          if (attributeName === "class") {
            if (target instanceof Element && target.closest(navigation)) checkUnread = true;
            continue;
          }
          if (addedNodes.length || removedNodes.length) checkUnread = true;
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
        if (checkUnread) reportUnread();
        if (changed) scheduleScan();
        else reportHuddle();
      });
      if (document.body) {
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributeFilter: [
            "class",
            "data-item-key",
            "data-msg-ts",
            "data-msg-channel-id",
            "data-qa",
            "data-qa-placeholder",
            "data-qa-unprocessed",
            "data-ts",
            "data-channel-id",
            "href",
            ...inviteAttributes,
          ],
        });
      }
      reportUnread();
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
