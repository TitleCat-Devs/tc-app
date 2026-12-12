import { expect, it, vi } from "vite-plus/test";

import { PANTHER_SLACK_ASK_CHANNEL } from "./channels.ts";

const sendToHost = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ ipcRenderer: { on: vi.fn(), sendToHost } }));

it("attaches the clicked Slack row, ignoring quoted links, nested replies and recycled identities", async () => {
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
    row[0]!.click();
    expect(row[0]!.getAttribute("aria-busy")).toBe("true");
    expect(row[0]!.hasAttribute("data-added")).toBe(false);
  }
  expect(asks()).toEqual([
    { type: PANTHER_SLACK_ASK_CHANNEL, channelId: "C1", ts: "1712345678.000100" },
    { type: PANTHER_SLACK_ASK_CHANNEL, channelId: "C1", ts: "1712345680.000200" },
    { type: PANTHER_SLACK_ASK_CHANNEL, channelId: "C2", ts: "1712345681.000300" },
    {
      type: PANTHER_SLACK_ASK_CHANNEL,
      channelId: "C2",
      ts: "1712345682.000400",
      threadTs: "1712345681.000300",
    },
  ]);

  const wrapper = document.getElementById("wrapper")!;
  wrapper.setAttribute("data-item-key", "1712345691.000500");
  buttons("compact")[0]!.click();
  expect(asks()).toHaveLength(4);
  await Promise.resolve();
  redraw();
  buttons("compact")[0]!.click();
  expect(asks().at(-1)).toMatchObject({ ts: "1712345691.000500" });
  wrapper.removeAttribute("data-item-key");
  await Promise.resolve();
  redraw();
  expect(buttons("compact")).toHaveLength(0);
  redraw();
  expect(buttons("nested")).toHaveLength(1);
  expect(buttons("reply")).toHaveLength(1);
});
