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
  button.title = "Add to thread. Shift-click to start a new thread.";
  button.style.cssText = `
    display:inline-flex; align-items:center; justify-content:center; flex:none;
    width:36px; height:36px; padding:0; border:0; border-radius:50%;
    cursor:pointer; color:inherit; background:transparent;
  `;
  button.addEventListener("mouseenter", () => {
    button.style.background = "color-mix(in srgb, currentColor 10%, transparent)";
  });
  button.addEventListener("mouseleave", () => {
    button.style.background = "transparent";
  });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute(
    "d",
    "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2zM12 7v6M9 10h6",
  );
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  button.append(svg);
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
