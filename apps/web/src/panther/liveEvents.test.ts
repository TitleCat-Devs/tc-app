import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createSseParser, readLiveEvent, type SseMessage } from "./liveEvents";
import { createLiveRouter, type LiveActions } from "./liveRouting";

function parse(chunks: ReadonlyArray<string>) {
  const messages: SseMessage[] = [];
  const push = createSseParser((message) => messages.push(message));
  for (const chunk of chunks) push(chunk);
  return messages;
}

describe("createSseParser", () => {
  it("dispatches events across chunk splits, CRLF, comments and multi-line data", () => {
    expect(
      parse([
        ': ping\r\n\r\nevent: hello\r\ndata: {"sources":["gmail"]}\r',
        "\n\r\nevent: change\ndata: line one\ndata:line two\n",
        "\nevent: resync\n\ndata: partial",
      ]),
    ).toEqual([
      { event: "hello", data: '{"sources":["gmail"]}' },
      { event: "change", data: "line one\nline two" },
      { event: "resync", data: "" },
    ]);
  });
});

describe("readLiveEvent", () => {
  it("reads notices and ignores what it doesn't know", () => {
    const slack = {
      source: "slack",
      type: "message",
      channel: "C1",
      ts: "1.2",
      threadTs: null,
      user: "U1",
    };
    expect(readLiveEvent({ event: "change", data: JSON.stringify(slack) })).toEqual({
      kind: "change",
      notice: slack,
    });
    expect(
      readLiveEvent({
        event: "change",
        data: JSON.stringify({ source: "presence", items: ["crm-issue:1", 2] }),
      }),
    ).toEqual({ kind: "change", notice: { source: "presence", items: ["crm-issue:1"] } });
    expect(readLiveEvent({ event: "resync", data: "" })).toEqual({ kind: "resync" });
    expect(readLiveEvent({ event: "hello", data: "{}" })).toBeNull();
    expect(readLiveEvent({ event: "change", data: "not json" })).toBeNull();
    expect(
      readLiveEvent({ event: "change", data: JSON.stringify({ ...slack, type: "typing" }) }),
    ).toBeNull();
  });
});

describe("createLiveRouter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    const actions = {
      syncMail: vi.fn(() => Promise.resolve()),
      syncCalendar: vi.fn(() => Promise.resolve()),
      syncTeamInbox: vi.fn(() => Promise.resolve()),
      onSlackNotice: vi.fn(() => Promise.resolve()),
    } satisfies LiveActions;
    return { actions, route: createLiveRouter(actions) };
  }

  const slack = (channel: string, ts: string) =>
    ({
      kind: "change",
      notice: { source: "slack", type: "message", channel, ts, threadTs: null, user: null },
    }) as const;

  it("coalesces targeted team inbox changes without refreshing other sections", async () => {
    const { actions, route } = setup();
    for (const message of parse([
      'event: change\ndata: {"source":"team-in',
      'box"}\n\nevent: change\ndata: {"source":"team-inbox"}\n\n',
    ])) {
      const event = readLiveEvent(message);
      if (event) route(event);
    }
    await vi.advanceTimersByTimeAsync(300);
    expect(actions.syncTeamInbox).toHaveBeenCalledOnce();
    expect(actions.syncMail).not.toHaveBeenCalled();
    expect(actions.syncCalendar).not.toHaveBeenCalled();
    expect(actions.onSlackNotice).not.toHaveBeenCalled();
  });

  it("batches a burst per conversation and spaces Mail syncs", async () => {
    const { actions, route } = setup();
    route(slack("C1", "1"));
    route(slack("C1", "2"));
    route(slack("C2", "3"));
    route({ kind: "change", notice: { source: "gmail", historyId: "10" } });
    route({ kind: "change", notice: { source: "gmail", historyId: "11" } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(actions.onSlackNotice).toHaveBeenCalledTimes(2);
    expect(actions.onSlackNotice).toHaveBeenCalledWith("C1", [
      expect.objectContaining({ ts: "1" }),
      expect.objectContaining({ ts: "2" }),
    ]);
    expect(actions.syncMail).toHaveBeenCalledExactlyOnceWith("11");

    route({ kind: "change", notice: { source: "gmail", historyId: "12" } });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(actions.syncMail).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(actions.syncMail).toHaveBeenLastCalledWith("12");
  });

  it("never overlaps runs for one conversation", async () => {
    const { actions, route } = setup();
    let finish = () => {};
    actions.onSlackNotice.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    route(slack("C1", "1"));
    await vi.advanceTimersByTimeAsync(300);
    route(slack("C1", "2"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(actions.onSlackNotice).toHaveBeenCalledOnce();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(actions.onSlackNotice).toHaveBeenCalledTimes(2);
  });

  it("refreshes every source on resync, asking Gmail for its historyId", async () => {
    const { actions, route } = setup();
    route({ kind: "change", notice: { source: "gmail", historyId: "10" } });
    route({ kind: "resync" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(actions.syncMail).toHaveBeenCalledExactlyOnceWith(null);
    expect(actions.syncCalendar).toHaveBeenCalledOnce();
    expect(actions.syncTeamInbox).toHaveBeenCalledOnce();
  });
});
