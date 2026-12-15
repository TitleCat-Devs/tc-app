import { ipcRenderer } from "electron";

import { PANTHER_SLACK_HUDDLE_LAYOUT_CHANNEL } from "./channels.ts";

const GALLERY = '[data-qa="huddle_window_content_container"]';
const CENTER = '[data-qa="huddle_toolbar_buttons_center"]';
const SHARE = '[data-qa="huddle_toolbar_screenshare_button"]';
const MIC = '[data-qa="segmented-mute-button-main"], [data-qa="huddle_video_modal_footer"]';
const CAMERA = '[data-qa="huddle_camera_huddle_toolbar"]';
const LEAVE = '[data-qa="huddle_toolbar__leave_button"]';
const ACTION = `:is(${MIC}, ${CAMERA}, ${SHARE}, ${LEAVE})`;
const LAYOUT = "data-panther-huddle-layout";
const GROUP = "data-panther-huddle-switcher";
const MODES = ["Full", "Floating", "Bar"] as const;
type Mode = (typeof MODES)[number];

const STYLES = `
[${GROUP}] {
  -webkit-app-region: no-drag;
  display: inline-flex;
  flex: none;
  align-self: center;
  box-sizing: border-box;
  padding: 2px;
  margin-inline: 8px;
  gap: 2px;
  border-radius: 8px;
  background: color-mix(in srgb, currentColor 10%, transparent);
}
[${GROUP}] button {
  font: 550 12px/1 system-ui, sans-serif;
  color: inherit;
  background: transparent;
  border: none;
  padding: 0 10px;
  height: 26px;
  border-radius: 6px;
  cursor: pointer;
}
[${GROUP}] button:hover { background: color-mix(in srgb, currentColor 10%, transparent) }
[${GROUP}] button[aria-pressed=true] {
  background: color-mix(in srgb, currentColor 20%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 45%, transparent);
}
[${GROUP}] button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px }
@media (forced-colors: active) {
  [${GROUP}] button[aria-pressed=true] { border: 1px solid Highlight }
}
html[${LAYOUT}=bar] .p-huddle_window { visibility: hidden !important }
html[${LAYOUT}] {
  & [${GROUP}] {
    position: fixed;
    right: 0;
    bottom: 10px;
    z-index: 101;
    color: #fff;
    & button { height: 32px }
    & button[aria-pressed=true] {
      background: #fff;
      color: #1a1d21;
      box-shadow: none;
    }
  }
  & .p-huddle_window_resize_button { display: none !important }
  & .p-huddle_window__content_container, & .p-huddle_window_content--compact_mode {
    max-height: calc(100vh - 88px) !important;
  }
  /* Slack measures this wrapper and removes its share button below 784px. */
  & :has(> [role="toolbar"] > ${CENTER}) {
    position: fixed !important;
    inset: auto auto 0 0 !important;
    display: block !important;
    padding: 0 !important;
    transform: none !important;
    width: 800px !important;
    min-width: 800px !important;
    height: 56px !important;
    z-index: 100;
    visibility: visible !important;
    background: #1a1d21;
  }
  & [role="toolbar"]:has(> ${CENTER}) {
    display: flex !important;
    align-items: center !important;
    justify-content: space-evenly !important;
    column-gap: 6px !important;
    width: 100vw !important;
    box-sizing: border-box;
    height: 56px !important;
    padding: 0 180px 0 8px !important;
    color: #fff;
    & :has(${ACTION}) { display: contents !important }
    & > :not(${ACTION}, :has(${ACTION})),
    & :has(${ACTION}) > :not(${ACTION}, :has(${ACTION})) { display: none !important }
    & ${SHARE} {
      display: inline-flex !important;
      align-items: center;
      width: auto !important;
      min-width: 0 !important;
      flex: 0 1 auto !important;
      max-width: none !important;
      gap: 6px;
      padding-inline: 10px !important;
      background: #c9f3e7 !important;
      color: #0c4038 !important;
    }
    & ${SHARE}::after {
      content: attr(aria-label);
      font: 600 12px/14px system-ui, sans-serif;
      min-width: 0;
      max-width: 128px;
      white-space: normal;
      text-wrap: balance;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow: hidden;
    }
  }
}
`;

export function installSlackHuddleLayout() {
  const style = document.createElement("style");
  style.textContent = STYLES;
  const group = document.createElement("div");
  group.setAttribute(GROUP, "");
  group.role = "group";
  group.ariaLabel = "Huddle layout";
  let mode: Mode = "Full";
  let shareLabel: string | null = null;

  const select = (next: Mode) => {
    if (mode === next) return;
    mode = next;
    if (mode !== "Full") document.documentElement.setAttribute(LAYOUT, mode.toLowerCase());
    for (const button of group.children) {
      button.ariaPressed = String(button.textContent === mode);
      // Slack's title bar manages tab order only while our buttons are inside it.
      if (mode !== "Full") button.removeAttribute("tabindex");
    }
    void ipcRenderer
      .invoke(PANTHER_SLACK_HUDDLE_LAYOUT_CHANNEL, next.toLowerCase())
      .catch(() => false)
      .then((ok) => {
        if (mode !== next) return;
        // Keep the share button mounted until the window has room for Slack's full toolbar.
        if (mode === "Full") document.documentElement.removeAttribute(LAYOUT);
        else if (!ok) select("Full");
      });
  };

  for (const label of MODES) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.ariaPressed = String(label === mode);
    button.addEventListener("click", (event) => {
      if (!event.isTrusted || !group.isConnected) return;
      event.stopPropagation();
      select(label);
    });
    group.append(button);
  }

  let observedToolbar: Element | null = null;
  const checkButtons = () => {
    if (mode === "Full" || !observedToolbar) return;
    for (const button of [...group.children, ...observedToolbar.querySelectorAll(ACTION)]) {
      const { x, y, width, height } = button.getBoundingClientRect();
      if (!button.contains(document.elementFromPoint(x + width / 2, y + height / 2))) {
        select("Full");
        return;
      }
    }
  };
  const bounds = new ResizeObserver(() => {
    if (mode !== "Full") window.requestAnimationFrame(checkButtons);
  });

  function sync() {
    const huddle = document.querySelector(GALLERY)?.closest(".p-huddle_window");
    if (!huddle && !observedToolbar) return;
    const toolbar = document.querySelector(CENTER)?.parentElement;
    const share = toolbar?.querySelector(SHARE);
    if (
      !huddle ||
      !share?.ariaLabel ||
      toolbar?.role !== "toolbar" ||
      !toolbar.querySelector(LEAVE) ||
      !toolbar.querySelector(MIC)
    ) {
      group.remove();
      bounds.disconnect();
      observedToolbar = null;
      shareLabel = null;
      select("Full");
      return;
    }
    // A changed share action means sharing started or stopped. The pressed
    // state also changes when Slack merely opens its screen picker menu.
    const changed = shareLabel !== null && shareLabel !== share.ariaLabel;
    shareLabel = share.ariaLabel;
    if (changed) select("Full");
    const slot =
      mode === "Full"
        ? (huddle.querySelector(".p-huddle_window_titlebar__box") ?? huddle)
        : document.body;
    if (!style.isConnected) document.head.append(style);
    if (!group.isConnected) slot.prepend(group);
    else if (group.parentElement !== slot) slot.moveBefore(group, slot.firstChild);
    if (observedToolbar !== toolbar) {
      observedToolbar = toolbar;
      bounds.disconnect();
      bounds.observe(toolbar);
      for (const action of toolbar.querySelectorAll(ACTION)) bounds.observe(action);
      bounds.observe(group);
    }
  }

  const observer = new MutationObserver(sync);
  observer.observe(document, {
    childList: true,
    subtree: true,
    attributeFilter: ["data-qa", "aria-label", "role", LAYOUT],
  });
  const release = () => {
    observer.disconnect();
    bounds.disconnect();
    observedToolbar = null;
    group.remove();
    document.documentElement?.removeAttribute(LAYOUT);
  };
  ipcRenderer.once(PANTHER_SLACK_HUDDLE_LAYOUT_CHANNEL, release);
  window.addEventListener("pagehide", release, { once: true });
  sync();
}
