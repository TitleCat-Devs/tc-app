import { describe, expect, it } from "vite-plus/test";

import type { GmailMessage } from "./gmailApi";
import {
  applyUnreadDelta,
  gmailThreadRef,
  mergeFirstPage,
  summarizeThread,
  type ThreadSummary,
  unreadBadge,
} from "./mailModel";
import { mergeMailPages, sharedAttachmentUrl, sharedMailbox, sharedThreadRef } from "./sharedMail";

describe("shared mail visibility", () => {
  const accounts = { accounts: ["lee@example.com"], support: null };
  const target = (mailbox: string) =>
    new URLSearchParams({ mailbox, q: "private query", label: "SENT" });

  it("uses only approved sources and makes a teammate link resolvable even by the mailbox owner", () => {
    expect(sharedMailbox(accounts, target("other@example.com"))).toBeNull();
    expect(sharedMailbox(accounts, target("support"))).toBeNull();
    const teammate = sharedMailbox(accounts, target("LEE@example.com"))!;
    expect(teammate).toMatchObject({ mailbox: "lee@example.com", folder: "all", support: false });
    const ref = sharedThreadRef(teammate, "conversation");
    expect(ref).toEqual({
      kind: "shared-mail",
      id: "shared-mail:conversation",
      staffWide: true,
      title: "CRM conversation",
      url: "/mail?mailbox=crm&thread=conversation",
    });
    const support = sharedMailbox({ ...accounts, support: "desk@example.com" }, target("support"))!;
    expect(support).toMatchObject({ mailbox: "desk@example.com", folder: "sent", support: true });
    expect(sharedThreadRef(support, "conversation")).toEqual({
      kind: "shared-mail",
      id: ref.id,
      title: "Support conversation",
      url: "/mail?mailbox=support&thread=conversation",
    });
  });

  it("keeps overlapping cursor pages in order without dropping other senders of the same subject", () => {
    const rows = ["a", "b", "c"].map((id) => ({ id, subject: "Re: Question" }));
    expect(mergeMailPages(rows.slice(0, 2), rows.slice(1))).toEqual(rows);
  });

  it("allows attachments only at the authenticated TitleCat origin", () => {
    const url = "https://app.titlecat.com/crm/files/attachment";
    expect(sharedAttachmentUrl(url)).toBe(url);
    expect(sharedAttachmentUrl("https://app.titlecat.com.bad.example/file")).toBeNull();
    expect(sharedAttachmentUrl("https://app.titlecat.com@example.com/file")).toBeNull();
    expect(sharedAttachmentUrl("javascript:alert(1)")).toBeNull();
  });
});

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

  it("links a Gmail row to the same conversation as its reader, ignoring drafts and mailbox IDs", () => {
    const draft = {
      ...message("draft", "me@example.org", "customer@example.org", ["DRAFT"]),
      payload: { headers: [{ name: "Message-ID", value: "<draft@example.org>" }] },
    };
    const reply = {
      ...message("received", "customer@example.org", "me@example.org"),
      payload: {
        headers: [
          { name: "Message-Id", value: "<reply@example.org>" },
          { name: "References", value: "<root@example.org> <parent@example.org>" },
        ],
      },
    };
    const summary = (messages: GmailMessage[]) =>
      summarizeThread({ id: "gmail", messages }, "me@example.org");
    const row = summary([draft, reply]);
    expect(row.itemId).toBe("email:root@example.org");
    expect(
      gmailThreadRef([{ messageId: "<root@example.org>", references: undefined }], "other"),
    ).toEqual({
      id: row.itemId,
      kind: "email",
      title: "Gmail conversation",
      url: "/mail?thread=other",
    });
    expect(summary([draft]).itemId).toBeNull();
    expect(summary([message("no-id", "customer@example.org", "me@example.org")]).itemId).toBeNull();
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
    itemId: null,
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
