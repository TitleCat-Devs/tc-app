import { expect, it, vi } from "vite-plus/test";

import { installCalendarOverlay } from "./calendarOverlay.ts";

it("only adds the opened occurrence and rejects stale or scripted clicks when Google reuses its popover", async () => {
  const occurrence = (day: number) => btoa(`weekly_202612${day}T090000Z member@example.test`);
  const add = vi.fn();
  document.body.innerHTML = `
      <div role="grid"><div data-eventid="${occurrence(13)}"></div></div>
      <div role="dialog" id="xEditDlg" data-eventid="${occurrence(13)}"><div role="toolbar"></div></div>
      <div role="dialog" id="xDetDlg" data-eventid="${occurrence(20)}">
        <div><span><button aria-label="Edit event"></button></span><button aria-label="Close"></button></div>
        <a href="https://calendar.google.com/calendar/event?eid=${occurrence(13)}">Another event</a>
      </div>`;
  using clicks = vi.spyOn(HTMLButtonElement.prototype, "addEventListener");
  const selector = 'button[aria-label="Add to thread"]';
  const dialog = document.getElementById("xDetDlg")!;
  const grid = document.querySelector('[role="grid"]')!;
  const gridContent = grid.outerHTML;
  installCalendarOverlay(add);
  const button = () => {
    expect(document.querySelectorAll(selector)).toHaveLength(1);
    return dialog.querySelector<HTMLButtonElement>(selector)!;
  };
  // jsdom cannot dispatch native input.
  const click = (target: HTMLButtonElement, shiftKey: boolean) => {
    const index = clicks.mock.contexts.findIndex(
      (node, i) => node === target && clicks.mock.calls[i]?.[0] === "click",
    );
    const listener = clicks.mock.calls[index]?.[1];
    if (typeof listener !== "function") throw new Error("Missing Calendar click listener");
    target.checkVisibility = () => true;
    listener.call(target, {
      isTrusted: true,
      shiftKey,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as MouseEvent);
  };
  const previous = button();
  previous.click();
  expect(add).not.toHaveBeenCalled();
  click(previous, false);
  dialog.dataset.eventid = occurrence(27);
  click(previous, false);
  await Promise.resolve();
  click(button(), true);
  dialog.hidden = true;
  click(button(), false);
  await Promise.resolve();
  expect(document.querySelector(selector)).toBeNull();
  expect(grid.outerHTML).toBe(gridContent);
  expect(add.mock.calls).toEqual([
    [occurrence(20), false],
    [occurrence(27), true],
  ]);
});
