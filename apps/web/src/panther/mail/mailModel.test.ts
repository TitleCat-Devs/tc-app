import { describe, expect, it } from "vite-plus/test";

import type { GmailMessage } from "./gmailApi";
import {
  applyUnreadDelta,
  listDateGroup,
  mergeFirstPage,
  summarizeThread,
  type ThreadSummary,
  unreadBadge,
} from "./mailModel";

describe("unreadBadge", () => {
  it("shows exact counts, caps at 99+ and hides zero", () => {
    expect(unreadBadge(undefined)).toBeNull();
    expect(unreadBadge({ count: 0, more: false })).toBeNull();
    expect(unreadBadge({ count: 7, more: false })).toBe("7");
    expect(unreadBadge({ count: 99, more: false })).toBe("99");
    expect(unreadBadge({ count: 100, more: false })).toBe("99+");
    expect(unreadBadge({ count: 100, more: true })).toBe("99+");
  });
});

describe("applyUnreadDelta", () => {
  it("adjusts exact counts and leaves counts past one page alone", () => {
    const unread = new Map([
      ["INBOX", { count: 3, more: false }],
      ["Label_1", { count: 100, more: true }],
    ]);
    const next = applyUnreadDelta(
      unread,
      new Map([
        ["INBOX", -5],
        ["Label_1", -1],
        ["SENT", -1],
      ]),
    );
    expect(next.get("INBOX")).toEqual({ count: 0, more: false });
    expect(next.get("Label_1")).toEqual({ count: 100, more: true });
    expect(next.has("SENT")).toBe(false);
  });
});

describe("listDateGroup", () => {
  // Wednesday, December 9 2026, afternoon local time.
  const now = new Date(2026, 11, 9, 15, 0);
  const at = (year: number, month: number, day: number, hour = 9) =>
    new Date(year, month, day, hour).getTime();
  const sunday = 0;
  const monday = 1;

  it("groups recent mail by day and week", () => {
    expect(listDateGroup(at(2026, 11, 9, 0), now, sunday, "en-US")).toBe("Today");
    expect(listDateGroup(at(2026, 11, 8, 23), now, sunday, "en-US")).toBe("Yesterday");
    expect(listDateGroup(at(2026, 11, 6), now, sunday, "en-US")).toBe("This week");
    expect(listDateGroup(at(2026, 11, 5), now, sunday, "en-US")).toBe("Last week");
    expect(listDateGroup(at(2026, 11, 6), now, monday, "en-US")).toBe("Last week");
    expect(listDateGroup(at(2026, 11, 7), now, monday, "en-US")).toBe("This week");
  });

  it("falls back to the month, with the year once it differs", () => {
    const lateInMonth = new Date(2026, 11, 23, 15, 0);
    expect(listDateGroup(at(2026, 11, 2), lateInMonth, sunday, "en-US")).toBe("Earlier this month");
    expect(listDateGroup(at(2026, 10, 20), now, sunday, "en-US")).toBe("November");
    expect(listDateGroup(at(2025, 11, 20), now, sunday, "en-US")).toBe("December 2025");
  });
});

describe("summarizeThread", () => {
  const message = (id: string, from: string, to: string, labelIds = ["INBOX"]): GmailMessage => ({
    id,
    threadId: "t1",
    labelIds,
    internalDate: "1765000000000",
    payload: {
      headers: [
        { name: "From", value: from },
        { name: "To", value: to },
        { name: "Subject", value: "Jefferson County" },
      ],
    },
  });

  it("shows the latest sender who isn't me, or my latest recipient", () => {
    const replied = summarizeThread(
      {
        id: "t1",
        messages: [
          message("m1", "Jordan Ellis <jordan@pinecrest.com>", "sam@titlecat.com"),
          message("m2", "Sam <sam@titlecat.com>", "jordan@pinecrest.com"),
        ],
      },
      "Sam@TitleCat.com",
    );
    expect(replied.avatar?.email).toBe("jordan@pinecrest.com");

    const sent = summarizeThread(
      { id: "t2", messages: [message("m3", "sam@titlecat.com", "Priya <priya@cascade.com>")] },
      "sam@titlecat.com",
    );
    expect(sent.participants).toBe("me");
    expect(sent.avatar).toEqual({ name: "Priya", email: "priya@cascade.com" });
  });
});

describe("mergeFirstPage", () => {
  const view = { kind: "label", labelId: "INBOX" } as const;
  const thread = (id: string, date: number): ThreadSummary => ({
    id,
    historyId: "1",
    subject: id,
    participants: "",
    avatar: null,
    messageCount: 1,
    snippet: "",
    date,
    labelIds: ["INBOX"],
    hasAttachment: false,
    lastMessageId: id,
  });
  const [a, b, c, d] = [thread("a", 40), thread("b", 30), thread("c", 20), thread("d", 10)];
  const noon = new Date(2026, 0, 5, 12).getTime();

  it("keeps the same list when the first page hasn't changed", () => {
    const previous = { view, threads: [a, b, c], nextPageToken: "p2", fetchedAt: noon };
    const fresh = { view, threads: [a, b], nextPageToken: "other" };
    expect(mergeFirstPage(previous, fresh, noon + 60_000)).toBe(previous);
  });

  it("puts a new first page ahead of the pages loaded after it", () => {
    const previous = { view, threads: [b, c, d], nextPageToken: "p3", fetchedAt: noon };
    const fresh = { view, threads: [a, b], nextPageToken: "p2" };
    expect(mergeFirstPage(previous, fresh, noon)).toEqual({
      view,
      threads: [a, b, c, d],
      nextPageToken: "p3",
      fetchedAt: noon,
    });
  });

  it("restarts from the fresh page when the loaded pages can't continue", () => {
    const previous = { view, threads: [a, b, c, d], nextPageToken: undefined, fetchedAt: noon };
    const fresh = { view, threads: [a, b], nextPageToken: "p2" };
    expect(mergeFirstPage(previous, fresh, noon)).toEqual({ ...fresh, fetchedAt: noon });
  });
});
