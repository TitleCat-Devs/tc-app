import { expect, it, vi } from "vite-plus/test";

import {
  PANTHER_SLACK_ASK_CHANNEL,
  PANTHER_SLACK_HUDDLE_CHANNEL,
  PANTHER_SLACK_OPEN_SESSION_CHANNEL,
  PANTHER_SLACK_PRESENCE_CHANNEL,
  PANTHER_SLACK_UNLINK_SESSION_CHANNEL,
  PANTHER_SLACK_UNREAD_CHANNEL,
  PANTHER_SLACK_VISIBLE_CHANNEL,
} from "./channels.ts";
import { installSlackScreenShare } from "./slackScreenShare.ts";

const sendToHost = vi.hoisted(() => vi.fn());
const on = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ ipcRenderer: { on, sendToHost } }));

it("keeps one selected source through huddle quality changes and releases each temporary track", async () => {
  let liveTracks = 1;
  const cancelled = new DOMException("Cancelled", "NotAllowedError");
  const unsupported = new DOMException("Unsupported format", "OverconstrainedError");
  const video = {
    readyState: "live",
    clone() {
      liveTracks++;
      return { enabled: true, stop: () => liveTracks-- };
    },
    applyConstraints: (options: MediaTrackConstraints) => {
      // Chromium restarts the picker-backed source when only one track uses it.
      expect(liveTracks).toBe(2);
      if (options.width === 0) throw new TypeError("Invalid width");
      return options.height === 0 ? Promise.reject(unsupported) : Promise.resolve();
    },
  };
  const stream = { getVideoTracks: () => [video] };
  const capture = vi.fn().mockResolvedValueOnce(stream).mockRejectedValueOnce(cancelled);
  const devices = { getDisplayMedia: capture };
  vi.stubGlobal("navigator", { mediaDevices: devices });
  try {
    installSlackScreenShare();
    expect(await devices.getDisplayMedia({ video: true })).toBe(stream);
    const adjust = video.applyConstraints.bind(video);
    await adjust({ width: { max: 1920 } });
    await adjust({ frameRate: { min: 5 } });
    await adjust({ frameRate: { ideal: 15 }, width: { ideal: 2560 } });
    await expect(adjust({ height: 0 })).rejects.toBe(unsupported);
    expect(() => adjust({ width: 0 })).toThrow(TypeError);
    expect(liveTracks).toBe(1);
    expect(capture).toHaveBeenCalledTimes(1);
    await expect(devices.getDisplayMedia({ video: true })).rejects.toBe(cancelled);
    expect(capture).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("binds Slack actions to their original rows and reports incoming huddles even while parked", async () => {
  const frames: FrameRequestCallback[] = [];
  using _frame = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((callback) => frames.push(callback));
  const redraw = () => {
    window.dispatchEvent(new Event("popstate"));
    const frame = frames.shift();
    if (!frame) throw new Error("Missing Slack overlay scan");
    frame(0);
  };
  window.history.replaceState(null, "", "/client/T1/C1");
  const toolbar = `<div class="c-message_actions__container c-message__actions">
    <div class="c-message_actions__group" data-qa="message-actions" role="group">
      <button data-qa="react">React</button><button data-qa="more_message_actions">More</button>
    </div>
  </div>`;
  document.body.innerHTML = `
    <div data-qa="virtual-list-item" data-item-key="1712345678.000100">
      <div id="standard" data-qa="message_container">
        <a href="https://work.slack.com/archives/C9/p1712345678000900">Quoted link</a>
        <a class="c-timestamp" href="https://work.slack.com/archives/C1/p1712345678000100">Yesterday</a>
        <div class="c-message_actions__container c-message_actions__group" data-qa="file_actions"></div>
        ${toolbar}
      </div>
    </div>
    <div id="wrapper" data-qa="virtual-list-item" data-item-key="1712345680.000200">
      <div id="compact" data-qa="message_container">
        <div data-qa="message-text">
          <a class="c-timestamp" href="https://work.slack.com/archives/C9/p1712345678000900">Quote</a>
          ${toolbar}
        </div>
      </div>
    </div>
    <div id="unidentified" data-qa="message_container">
      <blockquote>
        <div data-qa="message_container">
          <a class="c-timestamp" href="https://work.slack.com/archives/C9/p1712345678000900">Quoted timestamp</a>
        </div>
      </blockquote>
    </div>
    <div id="nested" data-qa="message_container">
      <a data-qa="message_timestamp" href="https://work.slack.com/archives/C2/p1712345681000300">Parent</a>
      ${toolbar}
      <div id="reply" data-qa="message_container">
        <div class="c-message_kit__gutter__left"></div>
        <a class="c-timestamp" href="https://work.slack.com/archives/C2/p1712345682000400?thread_ts=1712345681.000300">Reply</a>
        ${toolbar}
      </div>
    </div>
    <div id="ambiguous" data-qa="message_container">
      <a class="c-timestamp" href="https://work.slack.com/archives/C1/p1712345691000100"></a>
      <a class="c-timestamp" href="https://work.slack.com/archives/C2/p1712345692000100"></a>
      ${toolbar}
    </div>
    <div data-qa="virtual-list-item" data-item-key="1712345680.000200">
      <div id="conflicted" data-qa="message_container" data-ts="1712345699.000200">${toolbar}</div>
    </div>
    <div id="dm" data-qa="message_container" data-msg-ts="1712345699.000700" data-msg-channel-id="D1">
      ${toolbar}
    </div>
  `;
  // jsdom cannot dispatch native input.
  using clicks = vi.spyOn(HTMLButtonElement.prototype, "addEventListener");
  const click = (button: HTMLButtonElement, shiftKey = false) => {
    const index = clicks.mock.contexts.findIndex(
      (target, i) => target === button && clicks.mock.calls[i]?.[0] === "click",
    );
    const listener = clicks.mock.calls[index]?.[1];
    if (typeof listener !== "function") throw new Error("Missing Slack click listener");
    listener.call(button, {
      isTrusted: true,
      shiftKey,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as MouseEvent);
  };
  await import("./slack-overlay-preload.ts");
  redraw();
  const buttons = (id: string) =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>(`#${id} [data-panther-slack-overlay="add-btn"]`),
    ).filter((button) => button.closest('[data-qa="message_container"]')?.id === id);
  const asks = () =>
    sendToHost.mock.calls
      .filter(([channel]) => channel === PANTHER_SLACK_ASK_CHANNEL)
      .map(([, payload]) => payload);
  expect(document.querySelector("#unidentified button")).toBeNull();
  expect(buttons("ambiguous")).toHaveLength(0);
  expect(buttons("conflicted")).toHaveLength(0);
  expect(buttons("compact")).toHaveLength(0);
  const compact = document.getElementById("compact")!;
  compact.insertAdjacentHTML("beforeend", toolbar);
  await Promise.resolve();
  redraw();
  for (const id of ["standard", "compact", "nested", "reply", "dm"]) {
    const row = buttons(id);
    expect(row).toHaveLength(1);
    const group = row[0]!.parentElement!;
    expect(group.getAttribute("data-qa")).toBe("message-actions");
    expect(group.firstElementChild).toBe(row[0]);
    expect(group.textContent?.trim()).toBe("ReactMore");
    row[0]!.focus();
    expect(document.activeElement).toBe(row[0]);
    click(row[0]!, id === "compact");
    expect(row[0]!.getAttribute("aria-busy")).toBe("true");
    expect(row[0]!.hasAttribute("data-added")).toBe(false);
  }
  expect(asks()).toEqual([
    { type: PANTHER_SLACK_ASK_CHANNEL, channelId: "C1", ts: "1712345678.000100" },
    { type: PANTHER_SLACK_ASK_CHANNEL, channelId: "C1", ts: "1712345680.000200", newThread: true },
    { type: PANTHER_SLACK_ASK_CHANNEL, channelId: "C2", ts: "1712345681.000300" },
    {
      type: PANTHER_SLACK_ASK_CHANNEL,
      channelId: "C2",
      ts: "1712345682.000400",
      threadTs: "1712345681.000300",
    },
    { type: PANTHER_SLACK_ASK_CHANNEL, channelId: "D1", ts: "1712345699.000700" },
  ]);

  const receive = on.mock.calls.find(
    ([channel]) => channel === PANTHER_SLACK_PRESENCE_CHANNEL,
  )?.[1];
  const publish = (items: Record<string, unknown>) =>
    receive({}, { teamId: "T1", channelId: "C1", items });
  const itemId = "slack:C1:1712345680.000200";
  const employee = {
    badgeId: "public-token",
    action: "public",
    name: "Ana",
    title: "Check orders",
    status: "idle",
    statusLabel: "",
  };
  const firstId = "slack:C1:1712345678.000100";
  const mine = { ...employee, action: "thread", badgeId: "my-token" };
  const first = document.getElementById("standard")!;
  const firstPills = () =>
    first.querySelectorAll('[data-panther-slack-overlay="session-pill"][data-status]');
  receive({}, { teamId: "T2", channelId: "C1", items: { [firstId]: [mine] } });
  expect(firstPills()).toHaveLength(0);
  publish({ [firstId]: [mine], [itemId]: [mine] });
  expect(firstPills()).toHaveLength(1);
  const options = first.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!;
  click(options);
  const unlink = document.querySelector<HTMLButtonElement>('[aria-label="Unlink your thread"]')!;
  unlink.focus();
  publish({ [firstId]: [mine], [itemId]: [mine] });
  expect(document.activeElement).toBe(unlink);
  click(unlink);
  expect(sendToHost).toHaveBeenCalledWith(PANTHER_SLACK_UNLINK_SESSION_CHANNEL, {
    type: PANTHER_SLACK_UNLINK_SESSION_CHANNEL,
    itemId: firstId,
    badgeId: mine.badgeId,
  });
  const lookalike = { ...employee, badgeId: "other-token" };
  publish({ [firstId]: [employee, lookalike], [itemId]: [employee] });
  expect(firstPills()).toHaveLength(2);
  const working = { ...employee, status: "working", statusLabel: "Working" };
  publish({ [firstId]: [working], [itemId]: [employee] });
  expect(firstPills()[0]?.getAttribute("data-status")).toBe("working");
  const done = { ...employee, status: "done", statusLabel: "Done" };
  publish({ [firstId]: [done], [itemId]: [done] });
  expect(firstPills()).toHaveLength(1);
  expect(firstPills()[0]?.textContent).toContain("Done");
  publish({ [firstId]: [employee, lookalike], [itemId]: [employee] });
  const details = first.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!;
  click(details);
  document.activeElement?.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  expect(document.activeElement).toBe(details);
  expect(details.getAttribute("aria-expanded")).toBe("false");
  click(details);
  expect(document.querySelector('[data-tone="danger"]')).toBeNull();
  click(document.querySelector<HTMLButtonElement>('[data-panther-slack-overlay="popover-btn"]')!);
  const pill = document.querySelector<HTMLButtonElement>(
    '#compact [data-panther-slack-overlay="session-pill"]',
  )!;
  expect(pill.textContent).toContain("Ana");
  expect(pill.querySelector('[data-panther-slack-overlay="avatar"]')?.textContent).toBe("A");
  expect(pill.title).not.toContain("Idle");
  expect(pill.textContent).not.toContain("Check orders");
  const opens = () =>
    sendToHost.mock.calls.filter(([channel]) => channel === PANTHER_SLACK_OPEN_SESSION_CHANNEL);
  pill.click();
  expect(opens()).toHaveLength(1);
  publish({ [firstId]: [employee], [itemId]: [{ ...employee }] });
  click(pill);
  expect(opens()).toEqual([
    [
      PANTHER_SLACK_OPEN_SESSION_CHANNEL,
      { type: PANTHER_SLACK_OPEN_SESSION_CHANNEL, itemId: firstId, badgeId: employee.badgeId },
    ],
    [
      PANTHER_SLACK_OPEN_SESSION_CHANNEL,
      { type: PANTHER_SLACK_OPEN_SESSION_CHANNEL, itemId, badgeId: employee.badgeId },
    ],
  ]);
  const wrapper = document.getElementById("wrapper")!;
  wrapper.setAttribute("data-item-key", "1712345691.000500");
  click(buttons("compact")[0]!);
  click(pill);
  expect(opens()).toHaveLength(2);
  expect(asks()).toHaveLength(5);
  await Promise.resolve();
  redraw();
  expect(firstPills()).toHaveLength(1);
  click(buttons("compact")[0]!);
  expect(asks().at(-1)).toMatchObject({ ts: "1712345691.000500" });
  wrapper.removeAttribute("data-item-key");
  await Promise.resolve();
  redraw();
  expect(buttons("compact")).toHaveLength(0);
  redraw();
  expect(buttons("nested")).toHaveLength(1);
  expect(buttons("reply")).toHaveLength(1);
  const dm = document.getElementById("dm")!;
  const moved = buttons("reply")[0]!;
  dm.querySelector(".c-message__actions")!.replaceWith(moved.closest(".c-message__actions")!);
  const previousAsks = asks().length;
  click(moved);
  expect(asks()).toHaveLength(previousAsks);
  await Promise.resolve();
  redraw();
  click(buttons("dm")[0]!);
  expect(asks().at(-1)).toMatchObject({ channelId: "D1", ts: "1712345699.000700" });
  const dmId = "slack:D1:1712345699.000700";
  publish({ [dmId]: [{ ...mine, status: "done", statusLabel: "Done" }] });
  const dmPill = dm.querySelector<HTMLButtonElement>(
    '[data-panther-slack-overlay="session-pill"]',
  )!;
  expect(dmPill.textContent).toContain("Done");
  click(dm.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!);
  const menu = document.querySelector('[data-panther-slack-overlay="popover"]')!;
  expect(menu.querySelector('[data-status="done"]')?.textContent).toBe("Done");
  expect(menu.textContent).not.toContain("Check orders");
  dm.insertAdjacentHTML("afterbegin", '<div class="c-message_kit__tombstone"></div>');
  click(dmPill);
  expect(opens()).toHaveLength(2);
  await Promise.resolve();
  redraw();
  expect(dm.querySelector("[data-panther-slack-overlay]")).toBeNull();
  expect(menu.isConnected).toBe(false);
  expect(
    sendToHost.mock.calls.filter(([name]) => name === PANTHER_SLACK_VISIBLE_CHANNEL).at(-1)?.[1]
      .keys,
  ).not.toContain(dmId);
  publish({ [dmId]: [employee] });
  expect(dm.querySelector("[data-panther-slack-overlay]")).toBeNull();
  dm.querySelector(".c-message_kit__tombstone")!.remove();
  await Promise.resolve();
  redraw();
  expect(buttons("dm")).toHaveLength(1);
  expect(dm.querySelector('[data-panther-slack-overlay="session-pill"]')).toBeNull();

  // A busy unrelated sidebar must not trigger a full scan of the conversation.
  await Promise.resolve();
  if (frames.length) redraw();
  await Promise.resolve();
  const typing = document.createElement("aside");
  document.body.append(typing);
  for (let i = 0; i < 8; i++) {
    typing.textContent = "Typing " + i;
    await Promise.resolve();
  }
  expect(frames).toHaveLength(0);
  typing.append(first);
  await Promise.resolve();
  expect(frames).toHaveLength(1);
  redraw();

  // Park the guest: no more animation frames, only Slack's own DOM updates.
  const sidebar = document.createElement("section");
  sidebar.className = "p-channel_sidebar";
  const channel = document.createElement("div");
  channel.textContent = "Private channel name";
  sidebar.append(channel);
  document.body.append(sidebar);
  await Promise.resolve();
  const updates = () =>
    sendToHost.mock.calls
      .filter(([name]) => name === PANTHER_SLACK_UNREAD_CHANNEL)
      .map(([, value]) => value);
  const before = updates().length;
  channel.className = "p-channel_sidebar__channel--unread";
  await Promise.resolve();
  channel.className = "p-channel_sidebar__channel--has-badge";
  await Promise.resolve();
  channel.className = "";
  await Promise.resolve();
  expect(updates().slice(before)).toEqual([
    { teamId: "T1", unread: true },
    { teamId: "T1", unread: false },
  ]);
  expect(frames).toHaveLength(0);
  const huddles = () =>
    sendToHost.mock.calls
      .filter(([channel]) => channel === PANTHER_SLACK_HUDDLE_CHANNEL)
      .map(([, payload]) => payload);
  const invite = document.createElement("section");
  invite.className = "p-huddle_invite";
  invite.innerHTML = `
    <div id="huddle-invite-text">Join huddle with Private Sender</div>
    <button data-qa="huddle_invite_join">Join</button>
    <button data-qa="huddle_invite_declined">Decline</button>
  `;
  document.body.innerHTML = `
    <div data-qa="message_container">Join huddle with me<button>Join</button></div>
    <button data-qa="huddle_invite_join_go">Join</button>
    <button data-qa="huddle_invite_join_cancel">Not now</button>
  `;
  document.body.firstElementChild!.append(invite);
  await Promise.resolve();
  expect(huddles()).toEqual([]);
  document.body.append(invite);
  await Promise.resolve();
  invite.append("Private topic");
  await Promise.resolve();
  const ringing = { teamId: "T1", ringing: true };
  const ended = { teamId: "T1", ringing: false };
  expect(huddles()).toEqual([ringing]);
  // Slack disables both buttons on acceptance, then removes the invitation.
  invite.querySelector("button")!.disabled = true;
  await Promise.resolve();
  invite.remove();
  await Promise.resolve();
  expect(huddles()).toEqual([ringing, ended]);
  invite.querySelector("button")!.disabled = false;
  document.body.append(invite);
  await Promise.resolve();
  window.history.replaceState(null, "", "/client/T2/C2");
  window.dispatchEvent(new Event("popstate"));
  invite.append("Still from T1");
  await Promise.resolve();
  expect(huddles()).toEqual([ringing, ended, ringing, ended]);
});
