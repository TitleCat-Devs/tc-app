import { expect, it, vi } from "vite-plus/test";

import {
  PANTHER_SLACK_ASK_CHANNEL,
  PANTHER_SLACK_HUDDLE_CHANNEL,
  PANTHER_SLACK_OPEN_SESSION_CHANNEL,
  PANTHER_SLACK_PRESENCE_CHANNEL,
  PANTHER_SLACK_UNLINK_SESSION_CHANNEL,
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
  document.body.innerHTML = `
    <div data-qa="virtual-list-item" data-item-key="1712345678.000100">
      <div id="standard" data-qa="message_container">
        <a href="https://work.slack.com/archives/C9/p1712345678000900">Quoted link</a>
        <a class="c-timestamp" href="https://work.slack.com/archives/C1/p1712345678000100">Yesterday</a>
      </div>
    </div>
    <div id="wrapper" data-qa="virtual-list-item" data-item-key="1712345680.000200">
      <div id="compact" data-qa="message_container">
        <div data-qa="message-text">
          <a class="c-timestamp" href="https://work.slack.com/archives/C9/p1712345678000900">Quote</a>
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
      <div id="reply" data-qa="message_container">
        <div class="c-message_kit__gutter__left"></div>
        <a class="c-timestamp" href="https://work.slack.com/archives/C2/p1712345682000400?thread_ts=1712345681.000300">Reply</a>
      </div>
    </div>
    <div id="ambiguous" data-qa="message_container">
      <a class="c-timestamp" href="https://work.slack.com/archives/C1/p1712345691000100"></a>
      <a class="c-timestamp" href="https://work.slack.com/archives/C2/p1712345692000100"></a>
    </div>
    <div data-qa="virtual-list-item" data-item-key="1712345680.000200">
      <div id="conflicted" data-qa="message_container" data-ts="1712345699.000200"></div>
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
  for (const id of ["standard", "compact", "nested", "reply"]) {
    const row = buttons(id);
    expect(row).toHaveLength(1);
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
  ]);

  const publish = on.mock.calls.find(
    ([channel]) => channel === PANTHER_SLACK_PRESENCE_CHANNEL,
  )?.[1];
  const itemId = "slack:C1:1712345680.000200";
  const employee = {
    badgeId: "public-token",
    action: "public",
    name: "Ana",
    title: "Check orders",
    status: "idle",
    statusLabel: "Idle",
  };
  const firstId = "slack:C1:1712345678.000100";
  const mine = { ...employee, action: "thread", badgeId: "my-token" };
  const first = document.getElementById("standard")!;
  const firstPills = () =>
    first.querySelectorAll('[data-panther-slack-overlay="session-pill"][data-status]');
  publish({}, { items: { [firstId]: [mine], [itemId]: [mine] } });
  expect(firstPills()).toHaveLength(0);
  click(first.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!);
  click(document.querySelector<HTMLButtonElement>('[aria-label="Unlink Check orders"]')!);
  expect(sendToHost).toHaveBeenCalledWith(PANTHER_SLACK_UNLINK_SESSION_CHANNEL, {
    type: PANTHER_SLACK_UNLINK_SESSION_CHANNEL,
    itemId: firstId,
    badgeId: mine.badgeId,
  });
  const lookalike = { ...employee, badgeId: "other-token" };
  publish({}, { items: { [firstId]: [employee, lookalike], [itemId]: [employee] } });
  expect(firstPills()).toHaveLength(1);
  const working = { ...employee, status: "working", statusLabel: "Working" };
  publish({}, { items: { [firstId]: [working], [itemId]: [employee] } });
  expect(firstPills()[0]?.getAttribute("data-status")).toBe("working");
  publish({}, { items: { [firstId]: [employee], [itemId]: [employee] } });
  expect(firstPills()).toHaveLength(0);
  click(first.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!);
  expect(document.querySelector('[data-tone="danger"]')).toBeNull();
  click(document.querySelector<HTMLButtonElement>('[data-panther-slack-overlay="popover-btn"]')!);
  const pill = document.querySelector<HTMLButtonElement>(
    '#compact [data-panther-slack-overlay="session-pill"]',
  )!;
  expect(pill.textContent).toContain("Ana");
  expect(pill.querySelector('[data-panther-slack-overlay="avatar"]')?.textContent).toBe("A");
  expect(pill.title).toContain("Idle");
  const opens = () =>
    sendToHost.mock.calls.filter(([channel]) => channel === PANTHER_SLACK_OPEN_SESSION_CHANNEL);
  pill.click();
  expect(opens()).toHaveLength(1);
  publish({}, { items: { [firstId]: [employee], [itemId]: [{ ...employee }] } });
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
  expect(asks()).toHaveLength(4);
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
