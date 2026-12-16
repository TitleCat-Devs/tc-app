export interface ParsedMessageId {
  readonly channelId: string;
  readonly ts: string;
  readonly threadTs: string | null;
  readonly key: string;
}

const CLIENT_URL_RE = /^\/client\/([TE][A-Z0-9]+)(?:\/([CDG][A-Z0-9]+))?/;
const ARCHIVES_RE = /^\/archives\/([CDG][A-Z0-9]+)\/p(\d{1,12})(\d{6})\/?$/;
export const VIRTUAL_ROW = '[data-qa="virtual-list-item"][data-item-key]';
export const MESSAGE_ROW = '[data-qa="message_container"], [data-msg-ts][data-msg-channel-id]';
export const ROW_SELECTOR = `${VIRTUAL_ROW}, ${MESSAGE_ROW}`;
// Slack also uses .c-message_actions__container for file and image actions.
export const MESSAGE_ACTIONS =
  '[data-qa="message-actions"], .c-message__actions .c-message_actions__group, [data-qa="message_actions"]';
const PLACEHOLDER =
  '[data-qa-placeholder="true"], [data-qa-unprocessed="true"], [data-qa="privacy-reveal-overlay"], .c-message_kit__tombstone, .c-message__body--tombstone';
const EMBEDDED_CONTENT =
  'blockquote, [data-qa="message-text"], [data-qa="message_attachment"], .c-message_kit__text, .c-message_kit__attachments, .c-message_attachment, .c-unfurl';
export const ROW_BOUNDARY = `${ROW_SELECTOR}, ${EMBEDDED_CONTENT}`;
const TIMESTAMP =
  '.c-timestamp, [data-qa="message_timestamp"], [data-qa="timestamp"], time[datetime]';
const SLACK_TS_RE = /^(\d{1,12}\.\d{6})$/;

export function parseUrlContext(): {
  readonly teamId: string | null;
  readonly channelId: string | null;
} {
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

export function rowPart(row: Element, selector: string) {
  const first = row.querySelector(selector);
  if (!first || ownsPart(row, first)) return first;
  for (const part of row.querySelectorAll(selector)) {
    if (ownsPart(row, part)) return part;
  }
  return null;
}

export function parseMessageId(
  row: Element,
  fallbackChannelId: string | null,
): ParsedMessageId | null {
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
