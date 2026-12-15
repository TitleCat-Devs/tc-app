import { ADD_TO_THREAD_TOOLTIP } from "@t3tools/shared/panther/addToThread";
import { addToThreadIcon } from "./overlayIcon.ts";
const NATIVE_ACTION = 'button[aria-label], [role="button"][aria-label]';

function eventDetails() {
  const dialog = document.getElementById("xDetDlg");
  const eid = dialog?.dataset.eventid;
  if (
    !dialog ||
    !eid ||
    eid.length > 2048 ||
    !/^[\w+/-]+={0,2}$/.test(eid) ||
    dialog.closest('[hidden], [inert], [aria-hidden="true"]')
  )
    return null;
  return { dialog, eid };
}

function eventToolbar(dialog: HTMLElement) {
  const toolbar = dialog.querySelector('[role="toolbar"]');
  if (toolbar) return toolbar;
  // Calendar also renders the action row as a group of individually wrapped icon buttons.
  const first = dialog.querySelector(NATIVE_ACTION);
  for (let row = first?.parentElement; row && row !== dialog; row = row.parentElement) {
    if (row.querySelectorAll(NATIVE_ACTION).length > 1) return row;
  }
  return null;
}

type AddInvitation = (eid: string, newThread: boolean) => void;

function addButton(dialog: HTMLElement, eid: string, onAdd: AddInvitation) {
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("aria-label", "Add to thread");
  button.setAttribute("aria-description", "Shift-click to start a new thread.");
  button.title = ADD_TO_THREAD_TOOLTIP;
  button.style.cssText = `
    display:inline-flex; align-items:center; justify-content:center; flex:none;
    width:36px; height:36px; padding:0; border:0; border-radius:50%;
    cursor:pointer; color:inherit; background:transparent; outline-offset:-2px;
  `;
  button.addEventListener("focus", () => {
    if (button.matches(":focus-visible")) button.style.outline = "2px solid currentColor";
  });
  button.addEventListener("blur", () => {
    button.style.outline = "";
  });
  button.addEventListener("mouseenter", () => {
    button.style.background = "color-mix(in srgb, currentColor 10%, transparent)";
  });
  button.addEventListener("mouseleave", () => {
    button.style.background = "transparent";
  });
  button.append(addToThreadIcon(18));
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const current = eventDetails();
    if (
      !event.isTrusted ||
      current?.dialog !== dialog ||
      current.eid !== eid ||
      !dialog.contains(button) ||
      !button.checkVisibility()
    )
      return;
    onAdd(eid, event.shiftKey);
  });
  return button;
}

export function installCalendarOverlay(onAdd: AddInvitation) {
  let active: { button: HTMLButtonElement; eid: string } | null = null;
  const sync = () => {
    const current = eventDetails();
    if (active && current?.eid === active.eid && current.dialog.contains(active.button)) return;
    active?.button.remove();
    active = null;
    if (!current) return;
    const toolbar = eventToolbar(current.dialog);
    if (!toolbar) return;
    const button = addButton(current.dialog, current.eid, onAdd);
    active = { button, eid: current.eid };
    toolbar.prepend(button);
  };
  new MutationObserver(sync).observe(document, {
    childList: true,
    subtree: true,
    attributeFilter: ["data-eventid", "hidden", "inert", "aria-hidden"],
  });
  sync();
}
