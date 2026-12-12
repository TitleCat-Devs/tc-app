import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { mailReference, resolveMailReference } from "../links/mailReference";
import { requestTitlecat } from "../titlecat/titlecatAdmin";
import { mailThreadObject } from "./agentPrompt";
import type { GmailMessage, GmailThread } from "./gmailApi";
import {
  applyUnreadDelta,
  gmailThreadRef,
  mergeFirstPage,
  summarizeThread,
  type ThreadSummary,
  unreadBadge,
} from "./mailModel";
import { readThreadBody, writeMailAccount, writeThreadBody } from "./mailStore";
import { clearPersonalMailbox, currentMailbox, loadThreadBody } from "./mailSync";
import { parseMessage } from "./mime";
import { mergeMailPages, sharedAttachmentUrl, sharedMailbox, sharedThreadRef } from "./sharedMail";

vi.mock(import("../titlecat/titlecatAdmin"), async (load) => ({
  ...(await load()),
  titlecatSessionId: () => "fixture",
  requestTitlecat: vi.fn(),
}));

describe("Gmail conversation reads", () => {
  const email = "me@example.org";
  const request = vi.mocked(requestTitlecat);
  const message = (id: string, historyId = "1") => ({
    id,
    threadId: "t",
    historyId,
    payload: { mimeType: "text/plain", body: { data: btoa(id + historyId) } },
  });
  const index = (historyId: string, messages: readonly GmailMessage[]) => ({
    id: "t",
    historyId,
    messages: messages.map(({ payload: _, ...row }) => row),
  });

  afterEach(() => {
    clearPersonalMailbox();
    request.mockReset();
  });

  it("shares a 75-message read, then revalidates the cached bodies without redownloading them", async () => {
    writeMailAccount(email);
    const messages = Array.from({ length: 75 }, (_, i) => message(String(i)));
    const current = index("1", messages);
    const tooLarge = new Error("Too large", { cause: { status: 413, code: "too_large" } });
    request.mockRejectedValueOnce(tooLarge).mockResolvedValueOnce(current);
    for (const body of messages) request.mockResolvedValueOnce(body);
    request.mockResolvedValueOnce(current);
    const controller = new AbortController();
    const reader = loadThreadBody(email, "t", controller.signal);
    const add = loadThreadBody(email, "t");
    controller.abort();
    await expect(reader).rejects.toMatchObject({ name: "AbortError" });
    const thread = await add;
    expect(thread.messages).toEqual(messages);
    expect(readThreadBody(email, "t")).toBe(thread);
    request.mockReset().mockResolvedValueOnce(current);
    expect(await loadThreadBody(email, "t")).toBe(thread);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[1]?.body).toMatchObject({ query: { format: "metadata" } });
  });

  it("repairs incomplete bodies and includes a changed message and new reply during that read", async () => {
    writeMailAccount(email);
    const first = message("a");
    const old = message("b");
    const updated = message("b", "2");
    const reply = message("c", "3");
    writeThreadBody(email, {
      id: "t",
      historyId: "1",
      messages: [
        { ...first, payload: { mimeType: "text/plain", body: { size: 20, data: "YQ==" } } },
        old,
      ],
    });
    const latest = index("3", [first, updated, reply]);
    request
      .mockResolvedValueOnce(index("1", [first, old]))
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(latest)
      .mockResolvedValueOnce(updated)
      .mockResolvedValueOnce(reply)
      .mockResolvedValueOnce(latest);
    const result = await loadThreadBody(email, "t");
    expect(result.historyId).toBe("3");
    expect(result.messages?.map((row) => parseMessage(row).content.text)).toEqual([
      "a1",
      "b2",
      "c3",
    ]);
  });

  it("never hands another account a pending result or publishes a partial conversation", async () => {
    writeMailAccount(email);
    const loading = Promise.withResolvers<GmailThread>();
    request.mockReturnValueOnce(loading.promise);
    const old = loadThreadBody(email, "t");
    clearPersonalMailbox();
    const next = "another@example.org";
    writeMailAccount(next);
    request.mockResolvedValueOnce({ id: "t", messages: [{ id: "b", threadId: "t" }] });
    const fresh = loadThreadBody(next, "t");
    loading.resolve({ id: "t", messages: [message("a")] });
    await expect(old).rejects.toMatchObject({ name: "AbortError" });
    await expect(fresh).rejects.toThrow("whole conversation");
    expect(readThreadBody(email, "t")).toBeUndefined();
    expect(readThreadBody(next, "t")).toBeUndefined();
  });

  it("waits for a pending profile check before using a previous account’s cached list", async () => {
    writeMailAccount(email);
    writeThreadBody(email, { id: "t", historyId: "1", messages: [message("a")] });
    request.mockResolvedValueOnce({ emailAddress: "new@example.org", historyId: "2" });
    const profile = currentMailbox();
    const read = loadThreadBody(email, "t");
    await expect(read).rejects.toMatchObject({ name: "AbortError" });
    await expect(profile).resolves.toMatchObject({ email: "new@example.org" });
    expect(request).toHaveBeenCalledTimes(1);
    expect(readThreadBody(email, "t")).toBeUndefined();
  });

  it("never marks a shortened deferred text body as a complete attachment", async () => {
    const pending = parseMessage({
      ...message("a"),
      payload: { mimeType: "text/plain", body: { size: 40, data: "", attachmentId: "body" } },
    });
    request.mockResolvedValueOnce({ data: btoa("cut short") });
    await expect(
      mailThreadObject(
        { messages: [pending], myEmail: email, ref: null },
        new AbortController().signal,
      ),
    ).rejects.toThrow("couldn’t load a message");
  });
});

describe("exact mail references", () => {
  const request = vi.mocked(requestTitlecat);
  const threadId = "18af693d3fe901bc";
  const messageId = "18af693d3fe901bd";
  const shared = "15bd7244-a158-4e2a-8ea9-2880bdf92a2a";
  const reply = {
    id: messageId,
    threadId,
    payload: {
      headers: [
        { name: "Message-Id", value: "<late@example.org>" },
        { name: "References", value: "<root@example.org> <parent@example.org>" },
      ],
    },
  };
  const resolve = (key: string) => resolveMailReference(key, new AbortController().signal);

  afterEach(() => {
    request.mockReset();
  });

  it("matches the other recipient's reader using just the first non-draft message's identity headers", async () => {
    const key = mailReference(
      `https://mail.google.com/mail/?authuser=me%40example.org#all/${threadId}`,
    )!;
    expect(key).toBe(`gmail-thread:${threadId}`);
    expect(mailReference(`https://mail.google.com/mail/u/0/#inbox/${threadId}`)).toBe(key);
    expect(mailReference(`/mail?q=private&thread=${threadId}&signature=secret`)).toBe(key);
    expect(mailReference(`users/me/threads/${threadId}`)).toBe(key);
    const draft = { id: "dead", threadId, labelIds: ["DRAFT"] };
    request.mockResolvedValueOnce({ id: threadId, messages: [draft, reply] });
    const other = gmailThreadRef(
      [{ messageId: "<root@example.org>", references: undefined }],
      "other",
    );
    expect(await resolve(key)).toEqual([
      {
        kind: "email",
        id: other!.id,
        title: "Email conversation",
        url: "/mail?thread=" + threadId,
      },
    ]);
    expect(request.mock.calls.map(([path, options]) => [path, options?.body])).toEqual([
      [
        "/api/workspace",
        {
          service: "gmail",
          path: `/gmail/v1/users/me/threads/${threadId}`,
          query: {
            format: "metadata",
            metadataHeaders: ["Message-ID", "References"],
            fields: "id,messages(id,threadId,labelIds,payload(headers))",
          },
        },
      ],
    ]);
  });

  it("requires the exact requested message to be a sent or received member of the returned thread", async () => {
    const key = mailReference(`/gmail/v1/users/me/messages/${messageId}`)!;
    const message = { id: messageId, threadId };
    request
      .mockResolvedValueOnce(message)
      .mockResolvedValueOnce({ id: threadId, messages: [reply] });
    expect(await resolve(key)).toEqual([
      {
        kind: "email",
        id: "email:root@example.org",
        title: "Email conversation",
        url: "/mail?thread=" + threadId,
      },
    ]);
    expect(request.mock.calls[0]?.[1]?.body).toEqual({
      service: "gmail",
      path: `/gmail/v1/users/me/messages/${messageId}`,
      query: { format: "metadata", fields: "id,threadId" },
    });
    const other = { ...reply, id: "abcd" };
    for (const messages of [
      [other],
      [other, { ...reply, labelIds: ["DRAFT"] }],
      [{ ...reply, threadId: "abcd" }],
    ]) {
      request.mockResolvedValueOnce(message).mockResolvedValueOnce({ id: threadId, messages });
      expect(await resolve(key)).toEqual([]);
    }
    request.mockResolvedValueOnce({ ...message, threadId: "../other" });
    expect(await resolve(key)).toEqual([]);
  });

  it("ignores a different conversation or a first message without one clear RFC identity", async () => {
    const key = mailReference(`/mail?thread=${threadId}`)!;
    request.mockResolvedValueOnce({ id: "abcd", messages: [reply] });
    expect(await resolve(key)).toEqual([]);
    for (const headers of [
      [{ name: "Message-ID", value: "private text" }],
      [
        { name: "Message-ID", value: "<one@example.org>" },
        { name: "message-id", value: "<two@example.org>" },
      ],
    ]) {
      request.mockResolvedValueOnce({
        id: threadId,
        messages: [{ ...reply, payload: { headers } }],
      });
      expect(await resolve(key)).toEqual([]);
    }
  });

  it("stops a pending message lookup when the employee switches Google accounts", async () => {
    const message = Promise.withResolvers<unknown>();
    request.mockReturnValueOnce(message.promise);
    const pending = resolve(mailReference(`users/me/messages/${messageId}`)!);
    clearPersonalMailbox();
    message.resolve({ id: messageId, threadId });
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(request).toHaveBeenCalledOnce();
  });

  it("only verifies the staff-visible CRM copy and never follows pagination or loads text", async () => {
    const key = mailReference(`/mail?mailbox=crm&thread=${shared}&q=secret`)!;
    expect(mailReference(`/crm/threads/${shared}`)).toBe(key);
    const message = {
      id: "one",
      from: "sender@example.org",
      to: "other@example.org",
      cc: "",
      reply_to: "",
      date: 1,
      subject: "Sensitive subject",
      snippet: "Confidential",
    };
    request.mockResolvedValueOnce({ id: shared, next_page: "more", messages: [message] });
    expect(await resolve(key)).toEqual([
      {
        kind: "shared-mail",
        id: `shared-mail:${shared}`,
        title: "Shared conversation",
        url: "/mail?mailbox=crm&thread=" + shared,
      },
    ]);
    expect(request.mock.calls.map(([path, options]) => [path, options?.body])).toEqual([
      [
        "/api/crm",
        { method: "GET", path: `/shared-mail/threads/${shared}`, query: { mailbox: "crm" } },
      ],
    ]);
    request.mockResolvedValueOnce({ id: shared, next_page: "", messages: [] });
    expect(await resolve(key)).toEqual([]);
    request.mockRejectedValueOnce(new Error("Forbidden", { cause: { status: 403, code: null } }));
    expect(await resolve(key)).toEqual([]);
  });

  it("rejects ambiguous, opaque and off-site links and prevents forged lookup keys from reaching the proxy", async () => {
    for (const token of [
      "Re: County",
      "staff@example.org",
      threadId,
      `See /mail?thread=${threadId}`,
      `https://mail.google.com.bad.example/mail/#all/${threadId}`,
      `https://mail.google.com@other.example/mail/#all/${threadId}`,
      "https://mail.google.com/mail/u/0/#inbox/FMfcgzQVfoo",
      `https://mail.google.com/mail/u/0/?th=${messageId}#all/${threadId}`,
      `https://mail.google.com/mail/#search/${threadId}`,
      `/mail?thread=${threadId}&thread=${messageId}`,
      `/mail?q=x#fragment&thread=${threadId}`,
      `/mail?mailbox=crm&mailbox=support&thread=${shared}`,
      `/mail?mailbox=support&thread=${shared}`,
      `/mail?mailbox=crm&thread=${threadId}`,
      `users/other/threads/${threadId}`,
    ])
      expect(mailReference(token), token).toBeNull();
    expect(await resolve(`gmail-thread:${threadId}?q=extra`)).toEqual([]);
    expect(await resolve("shared-mail:../other")).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });
});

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
