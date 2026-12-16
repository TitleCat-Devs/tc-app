import { expect, it, vi } from "vite-plus/test";

import { fakeTimers } from "../../../test/render";
import { syncPersonalMail } from "../backgroundSync";
import {
  promoteTitlecatRequests,
  requestTitlecat,
  titlecatSessionId,
} from "../titlecat/titlecatAdmin";
import type { GmailMessage, MailChanges } from "./gmailApi";
import { openMailDisk, purgeMailDisk } from "./mailDisk";
import { summarizeThread } from "./mailModel";
import { readMailAccount, readThreadBody, readThreadList } from "./mailStore";
import {
  clearPersonalMailbox,
  loadThreadBody,
  mailViewProfile,
  openReaderThread,
  refreshMailView,
  syncMailCache,
} from "./mailSync";
import { mailCacheMetricsSnapshot, mailUsageSnapshot } from "./mailUsage";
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

it("gives the encrypted Inbox cache a bounded head start and filters removed rows without wiping the saved page", async () => {
  using request = await mailbox();
  const prior = await freshStore();
  const first = thread("a", [message("a", 1)]);
  const second = thread("b", [message("b", 1)]);
  await prior.apply(page("saved", [first, second]), false);
  await prior.savePage({
    view: inbox,
    threads: [summarizeThread(first, email), summarizeThread(second, email)],
    verifiedHistoryId: "100",
    fetchedAt: now,
    nextPageToken: "more",
  });

  const granted = Promise.withResolvers<typeof grant>();
  let profileCalls = 0;
  let listCalls = 0;
  let metadataCalls = 0;
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/titlecat-admin", "");
    const query = Object.fromEntries(url.searchParams);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    request.calls.push({ url: path, query, body });
    if (path === "/api/mail/sync" && query.profile === "1") {
      return Response.json(await granted.promise);
    }
    if (path === "/api/mail/sync") {
      return Response.json(page("saved", []));
    }
    if (body?.path === "/gmail/v1/users/me/profile") {
      profileCalls++;
      return Response.json({ emailAddress: email, historyId: "101" });
    }
    if (body?.path === "/gmail/v1/users/me/threads") {
      listCalls++;
      return Response.json({
        threads: [
          { id: "a", historyId: "101" },
          { id: "b", historyId: "101" },
        ],
      });
    }
    if (typeof body?.path === "string" && body.path.startsWith("/gmail/v1/users/me/threads/")) {
      metadataCalls++;
      const id = body.path.split("/").at(-1)!;
      return Response.json(thread(id));
    }
    return Response.json({}, { status: 400 });
  });

  const foreground = mailViewProfile();
  const started = syncPersonalMail();
  // While the verified grant check is still pending, Gmail must wait for the head start.
  await Promise.resolve();
  expect(profileCalls).toBe(0);
  expect(listCalls).toBe(0);
  granted.resolve(grant);
  expect((await foreground).email).toBe(email);
  await Promise.all([started, refreshMailView(inbox)]);

  expect(request.calls[0]).toMatchObject({ url: "/api/mail/sync", query: { profile: "1" } });
  expect(profileCalls).toBe(1);
  expect(listCalls).toBe(1);
  expect(
    request.calls.filter(({ url, query }) => url === "/api/mail/sync" && !query.profile),
  ).toHaveLength(1);
  expect(metadataCalls).toBe(0);
  expect(readThreadList(email, inbox)?.threads.map((row) => row.id)).toEqual(["a", "b"]);
  expect(mailCacheMetricsSnapshot()).toMatchObject({
    headStart: { hydrated: 1, timedOut: 0, skipped: 0 },
    summaryHits: { memory: 2, network: 0 },
  });

  // Removing one thread prunes only that row from the saved encrypted page instead of wiping it.
  await prior.apply(page("pruned", [], ["a"]), false);
  expect((await prior.page("INBOX"))?.threads.map((row) => row.id)).toEqual(["b"]);
  await prior.savePage({
    view: inbox,
    threads: [summarizeThread(second, email)],
    fetchedAt: now,
    nextPageToken: undefined,
  });
  await prior.apply(page("emptied", [], ["b"]), false);
  expect(await prior.page("INBOX")).toBeUndefined();
});

it("falls back to Gmail when the cache head start times out and does not restart the list when disk opens late", async () => {
  using request = await mailbox();
  const prior = await freshStore();
  const saved = thread("a", [message("a", 1)]);
  await prior.apply(page("saved", [saved]), false);
  await prior.savePage({
    view: inbox,
    threads: [summarizeThread(saved, email)],
    verifiedHistoryId: "100",
    fetchedAt: now,
    nextPageToken: undefined,
  });

  using _timers = fakeTimers({ now });
  const granted = Promise.withResolvers<typeof grant>();
  const listReady = Promise.withResolvers<void>();
  const listRelease = Promise.withResolvers<void>();
  const cacheReady = Promise.withResolvers<void>();
  let listCalls = 0;
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/titlecat-admin", "");
    const query = Object.fromEntries(url.searchParams);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    request.calls.push({ url: path, query, body });
    if (path === "/api/mail/sync" && query.profile === "1") {
      return Response.json(await granted.promise);
    }
    if (path === "/api/mail/sync") {
      cacheReady.resolve();
      return Response.json(page("saved", []));
    }
    if (body?.path === "/gmail/v1/users/me/profile")
      return Response.json({ emailAddress: email, historyId: "101" });
    if (body?.path === "/gmail/v1/users/me/threads") {
      listCalls++;
      listReady.resolve();
      await listRelease.promise;
      return Response.json({ threads: [{ id: "a", historyId: "101" }] });
    }
    return Response.json(saved);
  });

  const sync = syncPersonalMail();
  await vi.advanceTimersByTimeAsync(1_500);
  await listReady.promise;
  // Cache unlocks mid-loadPage and restores the 1-row saved page; refreshList must not restart.
  granted.resolve(grant);
  await cacheReady.promise;
  expect(readThreadList(email, inbox)?.threads.map((row) => row.id)).toEqual(["a"]);
  listRelease.resolve();
  await sync;

  expect(listCalls).toBe(1);
  expect(mailCacheMetricsSnapshot().headStart.timedOut).toBe(1);
});

it("reserves scheduler slots for interactive mail, drops aborted waiters, and promotes queued reads", async () => {
  using request = await mailbox();
  const gates = new Map<string, PromiseWithResolvers<void>>();
  const started: string[] = [];
  vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
    const label = new URL(String(input)).searchParams.get("label") ?? "";
    started.push(label);
    const gate = gates.get(label);
    if (gate) await gate.promise;
    return Response.json({ ok: true });
  });
  const call = (label: string, priority: "background" | "interactive", signal?: AbortSignal) => {
    const gate = Promise.withResolvers<void>();
    gates.set(label, gate);
    const promise = requestTitlecat("/api/test", {
      query: { label },
      priority,
      ...(signal ? { signal } : {}),
    });
    return { gate, promise };
  };

  try {
    // 4 background requests fill the background budget; a 5th queues to preserve 2 slots.
    const bg = [1, 2, 3, 4, 5].map((n) => call(`bg-${n}`, "background"));
    await vi.waitFor(() => expect(started).toEqual(["bg-1", "bg-2", "bg-3", "bg-4"]));

    // Two interactive requests start immediately in the 2 reserved slots.
    const fg1 = call("fg-1", "interactive");
    const fg2 = call("fg-2", "interactive");
    await vi.waitFor(() =>
      expect(started).toEqual(["bg-1", "bg-2", "bg-3", "bg-4", "fg-1", "fg-2"]),
    );

    // Queue an abortable background waiter and a promotable background waiter while all 6 slots are full.
    const abortController = new AbortController();
    const aborted = call("bg-abort", "background", abortController.signal);
    const promoteController = new AbortController();
    const promoted = call("bg-promote", "background", promoteController.signal);
    abortController.abort();
    await expect(aborted.promise).rejects.toMatchObject({ name: "AbortError" });

    // Promoting the queued background waiter lets it take the next freed slot ahead of bg-5.
    promoteTitlecatRequests(promoteController.signal);
    fg1.gate.resolve();
    await fg1.promise;
    await vi.waitFor(() =>
      expect(started).toEqual(["bg-1", "bg-2", "bg-3", "bg-4", "fg-1", "fg-2", "bg-promote"]),
    );

    const followUp = call("promoted-follow-up", "background", promoteController.signal);
    fg2.gate.resolve();
    await fg2.promise;
    await vi.waitFor(() => expect(started.at(-1)).toBe("promoted-follow-up"));
    followUp.gate.resolve();
    promoted.gate.resolve();
    for (const item of bg) item.gate.resolve();
    await Promise.all([followUp.promise, promoted.promise, ...bg.map((item) => item.promise)]);
    expect(started).toContain("bg-5");
    expect(started).not.toContain("bg-abort");
    expect(request.calls).toHaveLength(0);
  } finally {
    for (const gate of gates.values()) gate.resolve();
  }
});
