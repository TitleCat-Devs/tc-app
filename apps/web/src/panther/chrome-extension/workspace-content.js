import {
  MESSAGE_ACTIONS,
  ROW_SELECTOR,
  parseMessageId,
  parseUrlContext,
  rowPart,
} from "@t3tools/shared/panther/slackMessageDom";
import { mountItemControls, watchLinkedSessions } from "./itemControls.js";
import { checkedWebItem, gmailThreadId } from "./webItems";

const gmailRows = 'tr[role="row"], tr.zA';
const gmailHeading = "h2.hP, h2[data-thread-perm-id]";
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
    const title = row.querySelector(".bog, [data-thread-id]")?.textContent;
    if (id)
      items.push({
        anchor: row,
        key: "gmail:" + id,
        account,
        title,
        gmailRow: true,
        revealOn: row,
      });
  }
  return items;
}

const slackGutter = ".c-message_kit__gutter__right";

function slackItems() {
  const { channelId: channel } = parseUrlContext();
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
  for (const row of document.querySelectorAll(ROW_SELECTOR)) {
    const message = parseMessageId(row, channel);
    if (!message) continue;
    items.push({
      anchor: rowPart(row, slackGutter) ?? row,
      key: message.key,
      title: "Slack message",
      slackRow: row,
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
  const owned = new WeakSet();
  const controlSelector = "[data-panther-item-controls]";
  // An extension reload can leave controls in a document it is already open on.
  for (const host of document.querySelectorAll(controlSelector)) host.remove();
  if (location.hostname === "mail.google.com") {
    const rowSelector = "tr:has(> td[data-panther-gmail-actions])";
    const style = new CSSStyleSheet();
    // The column sits outside Gmail's flex layout so it also fits on wrapped rows.
    style.replaceSync(`
      ${rowSelector} {
        position: relative; box-sizing: border-box; padding-inline-end: 98px;
      }
      td[data-panther-gmail-actions] {
        position: absolute; inset-inline-end: 8px; inset-block-start: 7px;
        display: flex; padding: 0;
      }
    `);
    document.adoptedStyleSheets = [
      ...document.adoptedStyleSheets.filter(
        (sheet) => sheet.cssRules[0]?.selectorText !== rowSelector,
      ),
      style,
    ];
  }
  const refresh = watchLinkedSessions(() => [...mounted.values()].map(({ controls }) => controls));
  const itemFor = ({ key, account, title }) =>
    checkedWebItem(location.href, { key, account, title });
  const containerFor = (entry) => (entry.slackRow ? entry.anchor : entry.anchor.parentElement);
  const inPlace = (entry, host, cell) =>
    cell
      ? cell.parentElement === entry.anchor && host.parentElement === cell
      : host.parentElement === containerFor(entry);
  function sync() {
    const items = new Map(pageItems().map((entry) => [entry.anchor, entry]));
    for (const [anchor, { controls, cell }] of mounted) {
      const current = items.get(anchor);
      if (
        current?.key !== controls.item.key ||
        current?.account !== controls.item.account ||
        !controls.host.isConnected ||
        !inPlace(current, controls.host, cell)
      ) {
        controls.remove();
        cell?.remove();
        mounted.delete(anchor);
      }
    }
    for (const [anchor, entry] of items) {
      let controls = mounted.get(anchor)?.controls;
      if (!controls) {
        const item = itemFor(entry);
        if (!item || !anchor.parentElement) continue;
        const cell = entry.gmailRow ? document.createElement("td") : null;
        controls = mountItemControls({
          item,
          gmailRow: entry.gmailRow,
          revealOn: entry.revealOn,
          slack: Boolean(entry.slackRow),
          isCurrent: (host) => {
            if (!inPlace(entry, host, cell) || !anchor.isConnected) return false;
            const current = pageItems().find((item) => item.anchor === anchor);
            return (
              current?.key === item.key &&
              current.account === item.account &&
              (!entry.slackRow || current.slackRow === entry.slackRow)
            );
          },
          capture: (newThread) => ({ type: "pantherCaptureItem", item, newThread }),
        });
        owned.add(controls.host);
        if (controls.actionHost) owned.add(controls.actionHost);
        if (cell) {
          cell.dataset.pantherItemControls = "";
          cell.dataset.pantherGmailActions = "";
          owned.add(cell);
          cell.append(controls.host);
          anchor.append(cell);
        } else if (entry.slackRow) anchor.append(controls.host);
        else {
          controls.host.style.marginInline = "3px";
          if (entry.after) anchor.after(controls.host);
          else anchor.before(controls.host);
        }
        mounted.set(anchor, { controls, cell });
      }
      if (entry.slackRow) controls.placeSlackAction(rowPart(entry.slackRow, MESSAGE_ACTIONS));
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
    for (const { addedNodes } of changes) {
      for (const node of addedNodes) {
        if (node instanceof Element && node.matches(controlSelector) && !owned.has(node))
          node.remove();
      }
    }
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
      "data-ts",
      "data-channel-id",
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
