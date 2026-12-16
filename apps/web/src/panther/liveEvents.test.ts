import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { MAIL_FOCUS_GAP_MS } from "./backgroundSync";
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

  function setup(login?: () => number) {
    const actions = {
      syncMail: vi.fn(() => Promise.resolve()),
      syncMailCache: vi.fn(() => Promise.resolve()),
      syncCalendar: vi.fn(() => Promise.resolve()),
      syncTeamInbox: vi.fn(() => Promise.resolve()),
    } satisfies LiveActions;
    return { actions, route: createLiveRouter(actions, Date.now, login) };
  }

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
  });

  it("reconciles mailbox changes from other devices without a Gmail round trip", async () => {
    const { actions, route } = setup();
    const event = readLiveEvent({ event: "change", data: '{"source":"gmail-cache"}' });
    if (event) {
      route(event);
      route(event);
    }
    await vi.advanceTimersByTimeAsync(500);
    expect(actions.syncMailCache).toHaveBeenCalledOnce();
    expect(actions.syncMail).not.toHaveBeenCalled();
  });

  it("batches a burst and spaces Mail syncs", async () => {
    const { actions, route } = setup();
    route({ kind: "change", notice: { source: "gmail", historyId: "10" } });
    route({ kind: "change", notice: { source: "gmail", historyId: "11" } });
    route({ kind: "change", notice: { source: "gmail", historyId: "9" } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(actions.syncMail).toHaveBeenCalledExactlyOnceWith("11");

    route({ kind: "change", notice: { source: "gmail", historyId: "12" } });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(actions.syncMail).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(actions.syncMail).toHaveBeenLastCalledWith("12");
  });

  it("keeps a single follow-up while a slow inbox read is running", async () => {
    vi.setSystemTime(0);
    const { actions, route } = setup();
    const pending = Promise.withResolvers<void>();
    actions.syncTeamInbox.mockReturnValueOnce(pending.promise);
    const change = { kind: "change", notice: { source: "team-inbox" } } as const;
    route(change);
    await vi.advanceTimersByTimeAsync(300);
    route(change);
    await vi.advanceTimersByTimeAsync(300);
    route(change);
    await vi.advanceTimersByTimeAsync(300);
    expect(actions.syncTeamInbox).toHaveBeenCalledOnce();
    pending.resolve();
    await vi.advanceTimersByTimeAsync(1);
    expect(actions.syncTeamInbox).toHaveBeenCalledTimes(2);
    expect(actions.syncTeamInbox).toHaveBeenLastCalledWith(600);
  });

  it("drops queued notices on employee changes without delaying the new inbox", async () => {
    let epoch = 0;
    const { actions, route } = setup(() => epoch);
    route({ kind: "resync" });
    epoch++;
    route({ kind: "change", notice: { source: "gmail", historyId: "21" } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(actions.syncMail).toHaveBeenCalledExactlyOnceWith("21");
    expect(actions.syncTeamInbox).not.toHaveBeenCalled();
    expect(actions.syncCalendar).not.toHaveBeenCalled();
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

  it("stretches Mail focus refresh gap while the live feed is connected", () => {
    expect(MAIL_FOCUS_GAP_MS(true)).toBe(120_000);
    expect(MAIL_FOCUS_GAP_MS(false)).toBe(15_000);
  });
});
