import { expect, it, vi } from "vite-plus/test";

import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import type { GmailMessage, MailChanges } from "./gmailApi";
import { openMailDisk, purgeMailDisk } from "./mailDisk";
import { summarizeThread } from "./mailModel";
import { readMailAccount, readThreadBody, readThreadList } from "./mailStore";
import { clearPersonalMailbox, loadThreadBody, openReaderThread, syncMailCache } from "./mailSync";
import { mailUsageSnapshot } from "./mailUsage";
import { parseMessage } from "./mime";

const now = Date.UTC(2026, 9, 15);
const email = "owner@example.test";
const day = 86_400_000;
const grant = {
  emailAddress: email,
  grantId: "google-account",
  cacheKey: btoa("x".repeat(32)),
};
const inbox = { kind: "label", labelId: "INBOX" } as const;

function message(threadId: string, age = 0, id = threadId): GmailMessage {
  return {
    id,
    threadId,
    historyId: "101",
    internalDate: String(now - age * day),
    labelIds: ["INBOX"],
    payload: {
      mimeType: "text/html",
      headers: [{ name: "Subject", value: "Sample subject" }],
      body: { data: btoa("<b>Private example body</b>") },
    },
  };
}

function thread(id: string, messages = [message(id)]) {
  return { id, historyId: "101", complete: true, messages };
}

function page(
  cursor: string,
  threads: MailChanges["threads"],
  removed: string[] = [],
): MailChanges {
  return {
    emailAddress: email,
    grantId: grant.grantId,
    reset: false,
    more: false,
    cursor,
    threads,
    removed,
  };
}

const freshStore = () => openMailDisk(grant, titlecatSessionId()!, new AbortController().signal);

async function mailbox() {
  await purgeMailDisk();
  localStorage.setItem(
    "panther:titlecat-auth",
    JSON.stringify({ clientId: "test", sessionId: "employee-session", accessToken: "fixture" }),
  );
  const time = vi.spyOn(Date, "now").mockReturnValue(now);
  const responses: unknown[] = [];
  const calls: { url: string; query: Record<string, string>; body: unknown }[] = [];
  const network = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    calls.push({
      url: url.pathname.replace("/titlecat-admin", ""),
      query: Object.fromEntries(url.searchParams),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const next = responses.shift();
    const result = await (typeof next === "function" ? next() : next);
    return result instanceof Response
      ? result
      : Response.json(result ?? {}, { status: result ? 200 : 400 });
  });
  return {
    calls,
    responses,
    time,
    [Symbol.dispose]() {
      clearPersonalMailbox();
      localStorage.removeItem("panther:titlecat-auth");
      network.mockRestore();
      time.mockRestore();
    },
  };
}

it("reopens only after a grant check, pulls each delta once, and reads one encrypted body without Gmail", async () => {
  using request = await mailbox();
  const prior = await freshStore();
  const recent = thread("recent", [message("recent", 1)]);
  const rows = Array.from({ length: 60 }, (_, i) => thread("row-" + i));
  await prior.apply(page("saved", [recent, ...rows]), false);
  await prior.savePage({
    view: inbox,
    threads: [summarizeThread(recent, email)],
    fetchedAt: now,
    nextPageToken: "more",
  });
  const granted = Promise.withResolvers<typeof grant>();
  request.responses.push(
    granted.promise,
    { ...page("next", [thread("new")]), more: true },
    page("done", [thread("another")]),
  );
  const started = syncMailCache();
  expect(readMailAccount()).toBeUndefined();
  expect(readThreadList(email, inbox)).toBeUndefined();
  granted.resolve(grant);
  await started;
  expect(request.calls.map(({ url, query }) => [url, query])).toEqual([
    ["/api/mail/sync", { profile: "1" }],
    ["/api/mail/sync", { cursor: "saved" }],
    ["/api/mail/sync", { cursor: "next" }],
  ]);
  expect(
    readThreadList(email, inbox)
      ?.threads.map((row) => row.id)
      .sort(),
  ).toEqual(["another", "new", "recent"]);
  expect(readThreadBody(email, "recent")).toBeUndefined();
  expect(mailUsageSnapshot()).toMatchObject([{ operation: "sync.page", attempts: 2 }]);
  const signal = new AbortController().signal;
  const open = () => openReaderThread(email, recent.id, summarizeThread(recent, email), signal);
  const [first, other] = await Promise.all([open(), open()]);
  expect(first).toBe(other);
  expect(parseMessage(first.messages![0]!).content.html).toContain("Private example body");
  expect(mailUsageSnapshot().at(-1)).toMatchObject({ operation: "cache.read", attempts: 1 });
  expect(request.calls).toHaveLength(3);
  expect(readThreadBody(email, "row-1")).toBeUndefined();

  request.responses.push({ id: recent.id, historyId: "101", messages: recent.messages });
  await loadThreadBody(email, recent.id);
  expect(request.calls.at(-1)?.body).toMatchObject({ query: { format: "metadata" } });
  request.responses.push(page("deleted", [], [recent.id]));
  await syncMailCache();
  expect(request.calls.at(-1)?.query).toEqual({ cursor: "done" });
  expect(readThreadBody(email, recent.id)).toBeUndefined();
  expect(readThreadList(email, inbox)?.threads.map((row) => row.id)).not.toContain(recent.id);
  expect(await prior.read(recent.id)).toBeUndefined();
  expect(await prior.cursor()).toBe("deleted");
});

it("does not resurrect a removed row when delayed cache pages follow a verified Gmail cleanup", async () => {
  using request = await mailbox();
  const prior = await freshStore();
  await prior.savePage({
    view: inbox,
    threads: [],
    verifiedHistoryId: "150",
    fetchedAt: now,
    nextPageToken: undefined,
  });
  request.responses.push(
    grant,
    { ...page("before", [thread("gone")]), more: true },
    page("after", [{ ...thread("arrived"), historyId: "155" }]),
  );
  await syncMailCache();
  expect(readThreadList(email, inbox)?.threads.map((row) => row.id)).toEqual(["arrived"]);
  expect(readThreadList(email, inbox)?.verifiedHistoryId).toBe("150");
  expect(request.calls.map((call) => call.url)).toEqual(Array(3).fill("/api/mail/sync"));
});

it("never restores another employee or grant and clears resident and encrypted mail on loss of access", async () => {
  using request = await mailbox();
  const item = thread("first");
  const original = await freshStore();
  await original.apply(page("one", [item]), false);
  const other = await openMailDisk(grant, "another-login", new AbortController().signal);
  expect(await other.read(item.id)).toBeUndefined();
  expect(await other.cursor()).toBeUndefined();
  await other.apply(page("another", [item]), false);
  const rotated = await openMailDisk(
    { ...grant, grantId: "rotated" },
    "another-login",
    new AbortController().signal,
  );
  expect(await rotated.read(item.id)).toBeUndefined();

  request.responses.push(grant, page("start", [item]));
  await syncMailCache();
  await openReaderThread(
    email,
    item.id,
    summarizeThread(item, email),
    new AbortController().signal,
  );
  expect(readThreadBody(email, item.id)?.id).toBe(item.id);
  request.responses.push(Response.json({ code: "not_connected" }, { status: 409 }));
  await syncMailCache();
  expect(readThreadBody(email, item.id)).toBeUndefined();
  expect(readMailAccount()).toBeUndefined();
  const after = await freshStore();
  expect(await after.cursor()).toBeUndefined();
  expect(await after.read(item.id)).toBeUndefined();
});

it("trims only expired parts, bounds frequently opened older threads, and never saves file data or draft bodies", async () => {
  using request = await mailbox();
  const cache = await freshStore();
  const old = message("a", 6, "old");
  const group = thread("a", [old, message("a", 1, "new")]);
  await cache.apply(page("1", [group]), false);
  expect((await cache.read("a"))?.complete).toBe(true);
  request.time.mockReturnValue(now + 2 * day);
  await cache.trim();
  expect(await cache.read("a")).toMatchObject({
    complete: false,
    thread: { messages: [{ id: "new" }] },
  });
  const file = {
    ...message("b", 0),
    payload: {
      mimeType: "image/png",
      body: { attachmentId: "reference", data: btoa("not cached") },
    },
  };
  await cache.save(thread("b", [file, { ...message("b", 0, "draft"), labelIds: ["DRAFT"] }]), true);
  expect((await cache.read("b"))?.thread.messages).toEqual([
    { ...file, payload: { mimeType: "image/png", body: { attachmentId: "reference" } } },
  ]);
  const older = (id: string) => thread(id, [message(id, 10)]);
  await cache.save(older("frequent"), true);
  await cache.save(older("frequent"), true);
  for (let i = 0; i < 24; i++) {
    request.time.mockReturnValue(now + 2 * day + i + 1);
    await cache.save(older("old-" + i), true);
  }
  expect(await cache.read("frequent")).toBeDefined();
  expect(await cache.read("old-0")).toBeUndefined();
  expect(await cache.read("old-23")).toBeDefined();
  expect(await cache.read("a")).toBeDefined();
  request.time.mockReturnValue(now + 10 * day);
  await cache.trim();
  expect(await cache.read("a")).toBeUndefined();
  expect(await cache.read("frequent")).toBeUndefined();
});

it("repairs incomplete membership in Gmail, verifies drafts and ignores a late page on disconnect", async () => {
  using request = await mailbox();
  const newer = message("test", 0, "new");
  const older = message("test", 10, "old");
  const partial = { ...thread("test", [newer]), complete: false };
  request.responses.push(grant, page("1", [partial]));
  await syncMailCache();
  const index = { id: "test", historyId: "101", messages: [older, newer] };
  request.responses.push(index, older, index);
  const signal = new AbortController().signal;
  const opened = await openReaderThread(email, "test", summarizeThread(index, email), signal);
  expect(opened.messages?.map((row) => row.id)).toEqual(["old", "new"]);
  expect(request.calls[3]?.body).toMatchObject({
    path: "/gmail/v1/users/me/messages/old",
  });
  const draft = { ...message("test", 0, "draft"), labelIds: ["DRAFT"] };
  const full = { ...index, messages: [...index.messages, draft] };
  request.responses.push(full, draft, full);
  expect(
    (await openReaderThread(email, "test", summarizeThread(full, email), signal)).messages,
  ).toHaveLength(3);

  const started = Promise.withResolvers<void>();
  const deferred = Promise.withResolvers<MailChanges>();
  request.responses.push(() => {
    started.resolve();
    return deferred.promise;
  });
  const pending = syncMailCache();
  await started.promise;
  clearPersonalMailbox();
  deferred.resolve(page("late", [thread("late")]));
  await pending;
  expect(readMailAccount()).toBeUndefined();
  await expect((await freshStore()).cursor()).resolves.toBeUndefined();
});
