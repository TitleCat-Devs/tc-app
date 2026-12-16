/* global chrome */
import { position } from "@ui-sdk/core";
import { ADD_TO_THREAD_PATH, ADD_TO_THREAD_TOOLTIP } from "@t3tools/shared/panther/addToThread";

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
  :host { display:inline-flex; flex:none; vertical-align:middle; color:inherit; }
  [hidden] { display:none !important; }
  .controls { display:inline-flex; align-items:center; gap:4px; white-space:nowrap; }
  button { cursor:pointer; font:inherit; color:inherit; border:0; background:none; padding:0; }
  button:hover, button:focus-visible { background:color-mix(in srgb, currentColor 11%, transparent); }
  button:focus-visible { outline:2px solid currentColor; outline-offset:1px; }
  .add, .badge { display:inline-flex; flex:none; align-items:center; justify-content:center;
    min-width:28px; height:28px; border-radius:6px; gap:4px; }
  .add.reveal { opacity:0; }
  :host([data-row-hover]) .add.reveal, .controls:hover .add.reveal, .add.reveal:focus-visible { opacity:1; }
  .add.bordered { box-sizing:border-box; width:32px; height:32px;
    border:1px solid color-mix(in srgb, currentColor 23%, transparent); }
  :host([data-gmail-row]) { margin-block-start:5px; }
  :host([data-slack-sessions]) { display:block; }
  :host([data-slack-sessions]) .controls { display:flex; flex-wrap:wrap; }
  :host([data-slack-sessions][data-has-sessions]) .controls { padding-top:5px; }
  .slack-pill { display:inline-flex; align-items:center; gap:5px; min-width:0;
    height:24px; padding:0 6px; border:1px solid color-mix(in srgb, currentColor 14%, transparent);
    border-radius:7px; font:500 11.5px/1 system-ui; }
  .slack-pill .avatar { width:16px; height:16px; font-size:9px; }
  .slack-pill .avatar::after { display:none; }
  .slack-pill[data-status="working"] { background:#1d9bd121; }
  .slack-pill[data-status="needs-you"] { background:#e2991121; }
  .pill-name { overflow:hidden; text-overflow:ellipsis; }
  .session-status { display:inline-flex; align-items:center; gap:4px; font-weight:600; }
  .session-status::before { content:""; width:6px; height:6px; border-radius:50%; background:currentColor; }
  .session-status[data-status="working"]::before { background:#1d9bd1; }
  .session-status[data-status="needs-you"]::before { background:#e29911; }
  .session-status[data-status="done"]::before { background:#16a34a; }
  .session-status[data-status="idle"]::before { display:none; }
  .badge { font:600 11px/1 system-ui; padding:0 3px; }
  .avatar { position:relative; flex:none; display:grid; place-items:center;
    width:23px; height:23px; border-radius:50%; font:600 11px/1 system-ui;
    background:#dbeafe; color:#184a7b; }
  .avatar img { position:absolute; inset:0; width:100%; height:100%; border-radius:inherit;
    object-fit:cover; opacity:0; }
  .avatar img[data-loaded] { opacity:1; }
  .avatar.active::after { content:""; position:absolute; right:-1px; bottom:0;
    width:7px; height:7px; border-radius:50%; background:#089f69; border:1px solid #fff; }
  .list { margin:0; box-sizing:border-box; width:min(300px, calc(100vw - 24px)); max-height:260px; overflow:auto;
    padding:4px; color:#e7edf4; background:#1b2027; border:1px solid #414a55; border-radius:9px;
    box-shadow:0 8px 24px #0005; font:400 13px/1.35 system-ui; }
  .list button { display:flex; text-align:left; align-items:center; gap:8px;
    width:100%; min-height:38px; padding:6px 8px; border-radius:5px; box-sizing:border-box; }
  .label { min-width:0; overflow:hidden; }
  .label span { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .name { color:#b3becc; font-size:11px; }
`);

function button(label, className) {
  const node = document.createElement("button");
  node.type = "button";
  node.setAttribute("aria-label", label);
  node.className = className;
  return node;
}

function addIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const path = document.createElementNS(ns, "path");
  for (const [name, value] of Object.entries({
    viewBox: "0 0 24 24",
    width: "16",
    height: "16",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    svg.setAttribute(name, value);
  path.setAttribute("d", ADD_TO_THREAD_PATH);
  svg.append(path);
  return svg;
}

function avatar(session) {
  const node = document.createElement("span");
  node.className = session.active ? "avatar active" : "avatar";
  node.setAttribute("aria-hidden", "true");
  node.textContent =
    Array.from(session.name.match(/\p{L}+/gu)?.[0] ?? "?")[0]?.toUpperCase() ?? "?";
  if (session.photo) {
    const image = document.createElement("img");
    image.alt = "";
    image.referrerPolicy = "no-referrer";
    image.loading = "lazy";
    image.onload = () => {
      image.dataset.loaded = "";
    };
    image.src = session.photo;
    node.append(image);
  }
  return node;
}

function sessionStatusLabel(session) {
  if (session.status === "working") return "Working";
  if (session.status === "needs-you")
    return session.name === "You" ? "Needs you" : "Waiting on owner";
  if (session.status === "done") return "Done";
  return "";
}

function sessionStatusElement(session) {
  const text = sessionStatusLabel(session);
  if (!text) return null;
  const status = document.createElement("span");
  status.className = "session-status";
  status.dataset.status = session.status;
  status.textContent = text;
  return status;
}

export function mountItemControls({
  item,
  bordered,
  revealOn,
  slack,
  gmailRow,
  isCurrent,
  capture,
}) {
  const host = document.createElement("span");
  host.dataset.pantherItemControls = "";
  const actionHost = slack ? document.createElement("span") : null;
  if (slack) host.dataset.slackSessions = "";
  if (gmailRow) host.dataset.gmailRow = "";
  const root = host.attachShadow({ mode: "closed" });
  root.adoptedStyleSheets = [sheet];
  const controls = document.createElement("span");
  controls.className = "controls";
  const add = button("Add to thread", bordered ? "add bordered" : "add");
  const hover = new AbortController();
  if (revealOn) {
    add.classList.add("reveal");
    const options = { signal: hover.signal };
    const show = () => {
      host.dataset.rowHover = "";
    };
    const hide = () => {
      delete host.dataset.rowHover;
    };
    if (revealOn.matches(":hover")) show();
    revealOn.addEventListener("pointerenter", show, options);
    revealOn.addEventListener("pointerleave", hide, options);
  }
  add.title = ADD_TO_THREAD_TOOLTIP;
  add.setAttribute("aria-description", "Shift-click to start a new thread.");
  add.append(addIcon());
  const badge = button("Linked threads", "badge");
  badge.hidden = true;
  const list = document.createElement("div");
  list.className = "list";
  list.popover = "auto";
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", "Linked threads");
  controls.append(badge);
  if (actionHost) {
    actionHost.dataset.pantherItemControls = "";
    const actionRoot = actionHost.attachShadow({ mode: "closed" });
    actionRoot.adoptedStyleSheets = [sheet];
    actionRoot.append(add);
  } else if (gmailRow) controls.prepend(add);
  else controls.append(add);
  root.append(controls, list);
  let linked = [];
  let stopPosition;
  const usable = (event) => {
    event.preventDefault();
    event.stopPropagation();
    return event.isTrusted && isCurrent(host) && host.checkVisibility({ visibilityProperty: true });
  };

  add.addEventListener("click", async (event) => {
    if (!usable(event) || (actionHost && !actionHost.checkVisibility())) return;
    add.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage(capture(event.shiftKey));
      add.title = !result?.ok
        ? "Couldn’t add to thread. Try again."
        : result.panelOpened
          ? ADD_TO_THREAD_TOOLTIP
          : "Added. Open Panther from Chrome’s toolbar.";
    } catch {
      add.title = "Couldn’t add to thread. Reload the page and try again.";
    } finally {
      add.disabled = false;
    }
  });

  function open(session) {
    if (list.matches(":popover-open")) list.hidePopover();
    void chrome.runtime
      .sendMessage({
        type: "pantherOpenItemSession",
        key: item.key,
        account: item.account,
        shortcut: session.shortcut,
      })
      .then((result) => {
        if (!result?.ok) badge.title = "Couldn’t open this thread. Try again.";
      })
      .catch(() => undefined);
  }

  badge.addEventListener("click", (event) => {
    if (!usable(event)) return;
    if (linked.length === 1) open(linked[0]);
    else if (linked.length > 1) list.togglePopover({ source: badge });
  });

  list.addEventListener("toggle", () => {
    const isOpen = list.matches(":popover-open");
    badge.setAttribute("aria-expanded", String(isOpen));
    stopPosition?.();
    stopPosition = isOpen
      ? position(badge, list, { side: "bottom", align: "end", sideOffset: 4 })
      : undefined;
    if (isOpen) list.querySelector("button")?.focus({ preventScroll: true });
    else if (
      host.isConnected &&
      root.activeElement === null &&
      document.activeElement === document.body
    )
      badge.focus({ preventScroll: true });
  });

  function update(sessions) {
    if (
      sessions === linked ||
      (sessions.length === linked.length &&
        sessions.every(({ shortcut }, index) => shortcut === linked[index].shortcut))
    )
      return;
    linked = sessions;
    badge.hidden = sessions.length === 0;
    if (slack) {
      host.toggleAttribute("data-has-sessions", sessions.length > 0);
      for (const pill of controls.querySelectorAll(".slack-session")) pill.remove();
    }
    if (!sessions.length) {
      if (list.matches(":popover-open")) list.hidePopover();
      list.replaceChildren();
      return;
    }
    const first = sessions[0];
    const label =
      sessions.length === 1
        ? `Open ${first.title} · ${first.name}`
        : `${sessions.length} linked threads`;
    badge.setAttribute("aria-label", label);
    badge.title = label;
    const multi = sessions.length > 1;
    if (!multi && list.matches(":popover-open")) list.hidePopover();
    if (multi) badge.setAttribute("aria-expanded", String(list.matches(":popover-open")));
    else badge.removeAttribute("aria-expanded");
    if (slack) {
      badge.hidden = !multi;
      badge.className = "slack-pill";
      badge.textContent = sessions.length > 2 ? `+${sessions.length - 2} ▾` : "▾";
      for (const session of sessions.slice(0, 2)) {
        const status = sessionStatusElement(session);
        const label = [session.title, session.name, status?.textContent]
          .filter(Boolean)
          .join(" · ");
        const pill = button(label, "slack-pill slack-session");
        pill.title = label;
        pill.dataset.status = session.status;
        const name = document.createElement("span");
        name.className = "pill-name";
        name.textContent = session.name;
        pill.append(avatar(session), name);
        if (status) pill.append(status);
        pill.addEventListener("click", (event) => {
          if (usable(event)) open(session);
        });
        controls.insertBefore(pill, badge);
      }
    } else {
      badge.replaceChildren(
        avatar(first),
        ...(multi ? [document.createTextNode("+" + (sessions.length - 1))] : []),
      );
    }
    // Keep focus on the same row if a refresh arrives while the list is open.
    const focused = Array.from(list.children).indexOf(root.activeElement);
    const rows = multi
      ? sessions.map((session) => {
          const row = button(`${session.title} · ${session.name}`, "");
          const label = document.createElement("span");
          label.className = "label";
          const title = document.createElement("span");
          title.textContent = session.title;
          const name = document.createElement("span");
          name.className = "name";
          name.textContent = session.name;
          label.append(title, name);
          const status = slack ? sessionStatusElement(session) : null;
          if (status) label.append(status);
          row.append(avatar(session), label);
          row.addEventListener("click", (event) => {
            if (usable(event)) open(session);
          });
          return row;
        })
      : [];
    list.replaceChildren(...rows);
    if (focused >= 0) rows[Math.min(focused, rows.length - 1)]?.focus({ preventScroll: true });
  }

  return {
    host,
    actionHost,
    placeSlackAction: (toolbar) => {
      if (!actionHost) return;
      if (toolbar === null) actionHost.remove();
      else if (toolbar.firstElementChild !== actionHost) toolbar.prepend(actionHost);
    },
    item,
    update,
    remove: () => {
      hover.abort();
      stopPosition?.();
      actionHost?.remove();
      host.remove();
    },
  };
}

export function watchLinkedSessions(getControls) {
  let timer;
  let generation = 0;
  let requestKey = "";
  let lastRun = 0;
  let latest = new Map();
  const refresh = (force = false, clear = false) => {
    const controls = getControls().filter(({ host }) => host.isConnected && host.checkVisibility());
    const owners = new Map(controls.map(({ item }) => [item.key, item.account]));
    const key = JSON.stringify([...owners].sort());
    if (clear) latest = new Map();
    for (const control of getControls()) {
      const current = latest.get(control.item.key);
      if (clear || current?.account === control.item.account)
        control.update(current?.sessions ?? []);
    }
    if (!force && key === requestKey && Date.now() - lastRun < 19_000) return;
    requestKey = key;
    lastRun = Date.now();
    const current = ++generation;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!controls.length || document.hidden) return;
    const keys = [...owners.keys()];
    timer = setTimeout(() => {
      timer = undefined;
      const requests = [];
      for (let i = 0; i < keys.length; i += 50) {
        const batch = keys.slice(i, i + 50);
        requests.push(
          chrome.runtime
            .sendMessage({
              type: "pantherItemSessions",
              keys: batch,
              account: owners.get(batch[0]),
            })
            .then(
              (reply) => [batch, reply?.items],
              () => [batch, undefined],
            ),
        );
      }
      void Promise.all(requests).then((batches) => {
        if (current !== generation) return;
        latest = new Map([...latest].filter(([key]) => owners.has(key)));
        for (const [batch, items] of batches) {
          if (!items) continue;
          for (const key of batch)
            latest.set(key, { account: owners.get(key), sessions: items[key] ?? [] });
        }
        for (const control of getControls()) {
          const current = latest.get(control.item.key);
          if (current && current.account === control.item.account) control.update(current.sessions);
        }
      });
    }, 75);
  };
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "pantherRefreshItemSessions") refresh(true, message.clear !== false);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh(true);
  });
  window.addEventListener("focus", () => refresh());
  setInterval(() => {
    if (!document.hidden) refresh();
  }, 20_000);
  return refresh;
}
