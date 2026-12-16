import { mountItemControls, watchLinkedSessions } from "./itemControls.js";
import { checkedWebItem, gmailThreadId } from "./webItems";

const gmailRows = 'tr[role="row"], tr.zA';
const gmailHeading = "h2.hP, h2[data-thread-perm-id]";
const slackRows =
  '[data-qa="message_container"], [data-msg-ts][data-msg-channel-id], [data-qa="virtual-list-item"][data-item-key]';
const slackBodies =
  '[data-qa="message-text"], [data-qa="message_attachment"], blockquote, .c-unfurl, .c-message_kit__attachments';
const gmailIdAttribute = "data-legacy-thread-id";
const gmailMessageAttribute = "data-legacy-message-id";
const gmailMore =
  '[aria-label="More"][role="button"], button[aria-label="More"], [data-tooltip="More"][role="button"]';

function mailboxAccount() {
  const account = document.querySelector(
    'a[aria-label^="Google Account:"][href*="accounts.google.com"], [aria-label^="Google Account:"][role="button"]',
  );
  return account
    ?.getAttribute("aria-label")
    ?.match(/\(([a-z0-9_.+%-]+@[a-z0-9.-]+)\)\s*$/i)?.[1]
    ?.toLowerCase();
}

function gmailId(node) {
  const nested =
    node.getAttribute(gmailIdAttribute) ??
    node.querySelector(`[${gmailIdAttribute}]`)?.getAttribute(gmailIdAttribute);
  return nested && gmailThreadId.test(nested) ? nested : null;
}

function gmailItems() {
  const main = document.querySelector('[role="main"]');
  const account = mailboxAccount();
  if (!main || !account) return [];
  const items = [];
  const heading = main.querySelector(gmailHeading);
  if (heading && heading.checkVisibility()) {
    const route = /^#.+\/([a-f0-9]{1,16})$/.exec(location.hash);
    const threadIds = Array.from(
      new Set(
        [...main.querySelectorAll(`[${gmailIdAttribute}]`)]
          .filter((node) => !node.closest("tr") && node.checkVisibility())
          .map((node) => node.getAttribute(gmailIdAttribute))
          .filter((id) => gmailThreadId.test(id || "")),
      ),
    );
    const id = gmailId(heading) ?? route?.[1] ?? (threadIds.length === 1 ? threadIds[0] : null);
    if (id)
      items.push({
        anchor: heading,
        key: "gmail:" + id,
        account,
        title: heading.textContent,
        after: true,
      });
    for (const node of main.querySelectorAll(`[${gmailMessageAttribute}]`)) {
      const messageId = node.getAttribute(gmailMessageAttribute);
      const message = node.closest(".adn, [role='listitem']") ?? node;
      const more = message.querySelector(gmailMore);
      if (
        messageId &&
        gmailThreadId.test(messageId) &&
        more?.checkVisibility() &&
        (more.closest(".adn, [role='listitem']") ?? node) === message
      )
        items.push({
          anchor: more,
          key: "gmail-message:" + messageId,
          account,
          title: heading.textContent,
          revealOn: message,
        });
    }
  }
  for (const row of main.querySelectorAll(gmailRows)) {
    const id = gmailId(row);
    const date = row.querySelector(
      "td.xW > span:not([data-panther-item-controls]), td:last-child > time",
    );
    const title = row.querySelector(".bog, [data-thread-id]")?.textContent;
    if (id && date) items.push({ anchor: date, key: "gmail:" + id, account, title });
  }
  return items;
}

function slackPart(row, selector) {
  return [...row.querySelectorAll(selector)].find(
    (node) => node.closest(slackRows) === row && !node.closest(slackBodies),
  );
}

function slackItems() {
  const path = /^\/client\/[TE][A-Z0-9]+\/([CDG][A-Z0-9]+)(?:\/|$)/.exec(location.pathname);
  const channel = path?.[1];
  const items = [];
  if (channel) {
    const header = document.querySelector(
      '[data-qa="channel_header_title"], [data-qa="channel_name"]',
    );
    if (header)
      items.push({
        anchor: header,
        key: "slack-conversation:" + channel,
        title: header.textContent,
        after: true,
      });
  }
  for (const row of document.querySelectorAll(slackRows)) {
    if (
      row.closest(slackBodies) ||
      row.closest('[data-qa-placeholder="true"], [data-qa-unprocessed="true"]')
    )
      continue;
    const time = slackPart(
      row,
      '.c-timestamp, [data-qa="message_timestamp"], [data-qa="timestamp"], time[datetime]',
    );
    if (!time) continue;
    const wrapper = row.closest('[data-qa="virtual-list-item"][data-item-key]');
    const timestamps = [
      row.getAttribute("data-msg-ts"),
      row.getAttribute("data-ts"),
      wrapper?.getAttribute("data-item-key"),
    ].filter((value) => /^[1-9]\d{0,11}\.\d{6}$/.test(value ?? ""));
    const link = time.closest("a");
    const permalink = link && URL.parse(link.href);
    const match = permalink?.hostname.endsWith(".slack.com")
      ? /^\/archives\/([CDG][A-Z0-9]+)\/p([1-9]\d{0,11})(\d{6})\/?$/.exec(permalink.pathname)
      : null;
    const rowChannel =
      row.getAttribute("data-msg-channel-id") ?? row.getAttribute("data-channel-id");
    if (match) timestamps.push(match[2] + "." + match[3]);
    const ts = timestamps[0];
    const channelId = rowChannel ?? match?.[1] ?? channel;
    if (
      !channelId ||
      !ts ||
      timestamps.some((value) => ts !== value) ||
      (match && match[1] !== channelId)
    )
      continue;
    items.push({
      anchor: link ?? time,
      key: `slack:${channelId}:${ts}`,
      title: "Slack message",
      after: true,
    });
  }
  return items;
}

function calendarItems() {
  const dialog = document.querySelector(
    '#xDetDlg[data-eventid]:not([hidden]):not([aria-hidden="true"])',
  );
  const eid = dialog?.getAttribute("data-eventid");
  const button = dialog?.querySelector(
    '[role="toolbar"] button, button[aria-label], [role="button"][aria-label]',
  );
  return eid && button
    ? [
        {
          anchor: button,
          key: "google-calendar:" + eid,
          title: dialog.querySelector("#rAECCd, h2")?.textContent,
        },
      ]
    : [];
}

function headingItem(prefix, id) {
  const anchor = document.querySelector('main h1, [role="main"] h1, h1');
  return id && anchor ? [{ anchor, key: prefix + id, title: anchor.textContent, after: true }] : [];
}

function pageItems() {
  if (location.hostname === "mail.google.com") return gmailItems();
  if (location.hostname.endsWith(".slack.com")) return slackItems();
  if (location.hostname === "calendar.google.com") return calendarItems();
  if (location.hostname.endsWith(".granola.ai"))
    return headingItem("granola:", /^\/d\/([\w-]+)\/?$/.exec(location.pathname)?.[1]);
  if (location.hostname === "sentry.io" || location.hostname.endsWith(".sentry.io"))
    return headingItem(
      "sentry:",
      /^\/(?:organizations\/[^/]+\/)?issues\/(\d+)(?:\/|$)/.exec(location.pathname)?.[1],
    );
  return [];
}

function install() {
  const mounted = new Map();
  const refresh = watchLinkedSessions(() => [...mounted.values()]);
  const itemFor = ({ key, account, title }) =>
    checkedWebItem(location.href, { key, account, title });
  const controlSelector = "[data-panther-item-controls]";
  function sync() {
    const items = new Map(pageItems().map((entry) => [entry.anchor, entry]));
    for (const [anchor, controls] of mounted) {
      const current = items.get(anchor);
      if (
        current?.key !== controls.item.key ||
        current?.account !== controls.item.account ||
        !controls.host.isConnected ||
        controls.host.parentElement !== anchor.parentElement
      ) {
        controls.remove();
        mounted.delete(anchor);
      }
    }
    for (const [anchor, entry] of items) {
      if (mounted.has(anchor)) continue;
      const item = itemFor(entry);
      if (!item || !anchor.parentElement) continue;
      const controls = mountItemControls({
        item,
        revealOn: entry.revealOn,
        isCurrent: (host) => {
          if (host.parentElement !== anchor.parentElement || !anchor.isConnected) return false;
          const current = pageItems().find((item) => item.anchor === anchor);
          return current?.key === item.key && current.account === item.account;
        },
        capture: (newThread) => ({ type: "pantherCaptureItem", item, newThread }),
      });
      controls.host.style.marginInline = "3px";
      if (entry.after) anchor.after(controls.host);
      else anchor.before(controls.host);
      mounted.set(anchor, controls);
    }
    refresh();
  }

  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      sync();
    });
  }
  new MutationObserver((changes) => {
    if (
      changes.some(
        ({ addedNodes, removedNodes, type }) =>
          type === "attributes" ||
          [...addedNodes, ...removedNodes].some(
            (node) => node instanceof Element && !node.matches(controlSelector),
          ),
      )
    )
      schedule();
  }).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      gmailIdAttribute,
      gmailMessageAttribute,
      "data-msg-ts",
      "data-msg-channel-id",
      "data-item-key",
      "data-eventid",
      "href",
      "aria-hidden",
      "aria-label",
    ],
  });
  window.navigation?.addEventListener("currententrychange", schedule);
  window.addEventListener("hashchange", schedule);
  sync();
}

if (!globalThis.pantherWorkspaceItemsInstalled) {
  globalThis.pantherWorkspaceItemsInstalled = true;
  install();
}
