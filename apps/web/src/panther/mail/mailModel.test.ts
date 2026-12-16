import * as Option from "effect/Option";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { mailReference, resolveMailReference } from "../links/mailReference";
import { activityItem } from "../links/itemRef";
import { publishedItems } from "../links/publishedItems";
import { readWorkObject, workObjectRecord, workObjectRefs } from "../objects/workObject";
import { requestTitlecat } from "../titlecat/titlecatAdmin";
import { mailThreadObject } from "./agentPrompt";
import type { GmailMessage, GmailThread } from "./gmailApi";
import {
  applyUnreadDelta,
  gmailThreadRef,
  verifiedPage,
  summarizeThread,
  type ThreadSummary,
  unreadBadge,
} from "./mailModel";
import {
  readMailFolders,
  readThreadBody,
  readThreadList,
  removeDraftFromCache,
  writeMailAccount,
  writeThreadBody,
  writeThreadList,
} from "./mailStore";
import {
  changeThreadLabels,
  clearPersonalMailbox,
  currentMailbox,
  loadMoreThreads,
  loadThreadBody,
  prefetchMailView,
  refreshDrafts,
  refreshMailView,
  syncMailInBackground,
  watchMailView,
} from "./mailSync";
import { getGmailSenders, openMailDrive, validateGmailSender } from "./mailWritingApi";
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

  it("only reads opened folders and shares unchanged metadata across them", async () => {
    const folder = (labelId: string) => ({ kind: "label", labelId }) as const;
    const lists: string[] = [];
    const metadata: string[] = [];
    request.mockImplementation(async (_, options) => {
      const { path, query } = options!.body as {
        path: string;
        query?: { labelIds?: string[]; pageToken?: string; maxResults: number };
      };
      if (path.endsWith("/profile")) return { emailAddress: email, historyId: "1" };
      if (path.endsWith("/labels")) return { labels: [] };
      if (path.endsWith("/threads")) {
        const label = query?.labelIds?.[0] ?? "ALL";
        lists.push(query?.pageToken ?? label);
        const group = label === "ALL" ? "INBOX" : label;
        const threads = Array.from({ length: query!.maxResults }, (_, i) => ({
          id: `${group}-${i}`,
          historyId: "1",
        }));
        return { threads, nextPageToken: "later" };
      }
      const id = path.split("/").at(-1)!;
      const label = id.split("-")[0]!;
      metadata.push(id);
      return { id, historyId: "1", messages: [{ id, threadId: id, labelIds: [label] }] };
    });
    const stop = watchMailView(folder("INBOX"));
    await refreshMailView(folder("INBOX"));
    expect(lists).toEqual(["INBOX"]);
    expect(metadata).toHaveLength(25);
    for (const id of ["INBOX", "STARRED", "DRAFT", "ALL"]) {
      await refreshMailView(folder(id));
      const cached = readThreadList(email, folder(id));
      expect(cached?.threads).toHaveLength(25);
      await refreshMailView(folder(id));
      expect(readThreadList(email, folder(id))).toBe(cached);
    }
    stop();
    expect(lists).toEqual(["INBOX", "STARRED", "DRAFT", "ALL"]);
    expect(metadata).toHaveLength(75);
    expect(new Set(metadata).size).toBe(metadata.length);
  });

  it("does not recount every user label for each read receipt while the inbox is open", async () => {
    const inbox = { kind: "label", labelId: "INBOX" } as const;
    const stop = watchMailView(inbox);
    const counted: string[] = [];
    request.mockImplementation(async (_, options) => {
      const { path } = options!.body as { path: string };
      if (path.endsWith("/profile")) return { emailAddress: email, historyId: "1" };
      if (path.endsWith("/labels"))
        return {
          labels: ["INBOX", "SPAM", "Invoices"].map((id) => ({
            id,
            name: id,
            type: id === "Invoices" ? "user" : "system",
          })),
        };
      if (path.includes("/labels/")) {
        const id = path.split("/").at(-1)!;
        counted.push(id);
        return { id, threadsUnread: 0 };
      }
      return { threads: [], nextPageToken: "later" };
    });
    await refreshMailView(inbox);
    expect(counted).toEqual(["INBOX", "SPAM", "Invoices"]);
    await syncMailInBackground("2");
    await syncMailInBackground("3");
    expect(counted.slice(3)).toEqual(["INBOX", "INBOX"]);
    stop();
  });

  it("reconciles all loaded pages and badges after a bulk edit without reading each conversation", async () => {
    const inbox = { kind: "label", labelId: "INBOX" } as const;
    const stop = watchMailView(inbox);
    let changed = false;
    const ids = Array.from({ length: 100 }, (_, i) => String(i));
    const sizes: number[] = [];
    const detail: string[] = [];
    const cursors: string[] = [];
    const remaining = ids.filter((id) => id !== "29" && id !== "71");
    request.mockImplementation(async (_, options) => {
      const { path, query } = options!.body as {
        path: string;
        query: { maxResults: number; pageToken?: string; startHistoryId?: string };
      };
      const id = path.split("/").at(-1)!;
      if (path.endsWith("/profile"))
        return { emailAddress: email, historyId: changed ? "5000" : "100" };
      if (path.endsWith("/labels"))
        return {
          labels: ["INBOX", "Sentry", "gone"].map((id) => ({
            id,
            name: id,
            type: id === "INBOX" ? "system" : "user",
          })),
        };
      if (path.includes("/labels/")) {
        if (id === "gone" && changed) throw new Error("Label deleted during refresh");
        return { id, threadsUnread: changed ? 0 : id === "INBOX" ? 50 : 153 };
      }
      const updated = (id: string) => changed && Number(id) >= 25 && Number(id) < 75;
      const revision = (id: string) => (updated(id) ? String(200 + Number(id)) : "1");
      if (path.endsWith("/threads")) {
        sizes.push(query.maxResults);
        const first = Number(query.pageToken ?? 0);
        const last = first + query.maxResults;
        const threads = (changed ? remaining : ids)
          .slice(first, last)
          .map((id) => ({ id, historyId: revision(id) }));
        return { threads, nextPageToken: String(last) };
      }
      if (path.endsWith("/history")) {
        cursors.push(query.startHistoryId + "-" + (query.pageToken ?? ""));
        const last = !!query.pageToken;
        const history = ids.slice(last ? 50 : 25, last ? 75 : 50).map((id) => ({
          id: String(200 + Number(id)),
          labelsRemoved: [{ message: { threadId: id, id: "m" + id }, labelIds: ["UNREAD"] }],
        }));
        return { history, historyId: "5000", ...(last ? {} : { nextPageToken: "batch2" }) };
      }
      detail.push(id);
      const labelIds =
        !changed && Number(id) >= 25 && Number(id) < 75 ? ["INBOX", "UNREAD"] : ["INBOX"];
      return { id, historyId: revision(id), messages: [{ id: "m" + id, threadId: id, labelIds }] };
    });
    await refreshMailView(inbox);
    await loadMoreThreads(email, inbox);
    await loadMoreThreads(email, inbox);
    expect(detail).toHaveLength(75);
    expect(readMailFolders()?.unread.get("Sentry")?.count).toBe(153);
    changed = true;
    await expect(syncMailInBackground("5000")).rejects.toThrow("Label deleted during refresh");
    const page = readThreadList(email, inbox);
    expect(page?.threads.map((t) => t.id)).toEqual(remaining.slice(0, 75));
    expect(page?.threads.some((t) => t.labelIds.includes("UNREAD"))).toBe(false);
    expect(sizes).toEqual([25, 25, 25, 75]);
    expect(cursors).toEqual(["100-", "100-batch2"]);
    expect(detail.slice(75)).toEqual(["75", "76"]);
    expect(readMailFolders()?.unread.get("Sentry")).toEqual({ count: 0, more: false });
    expect(readMailFolders()?.unread.get("INBOX")?.count).toBe(0);
    stop();
  });

  it("limits metadata work when a bulk delete replaces every loaded page", async () => {
    const inbox = { kind: "label", labelId: "INBOX" } as const;
    const stop = watchMailView(inbox);
    let offset = 0;
    let reads = 0;
    request.mockImplementation(async (_, options) => {
      const { path, query } = options!.body as {
        path: string;
        query: { maxResults: number; pageToken?: string };
      };
      if (path.endsWith("/profile")) return { emailAddress: email, historyId: String(1 + offset) };
      if (path.endsWith("/labels")) return { labels: [] };
      if (path.endsWith("/threads")) {
        const first = Number(query.pageToken ?? offset);
        const threads = Array.from({ length: query.maxResults }, (_, i) => ({
          id: String(first + i),
          historyId: String(1 + offset),
        }));
        return { threads, nextPageToken: String(first + threads.length) };
      }
      reads++;
      const id = path.split("/").at(-1)!;
      return {
        id,
        historyId: String(1 + offset),
        messages: [{ id, threadId: id, labelIds: ["INBOX"] }],
      };
    });
    await refreshMailView(inbox);
    await loadMoreThreads(email, inbox);
    await loadMoreThreads(email, inbox);
    offset = 1000;
    reads = 0;
    await refreshMailView(inbox, true);
    expect(reads).toBe(25);
    expect(readThreadList(email, inbox)?.nextPageToken).toBe("1025");
    await loadMoreThreads(email, inbox);
    expect(readThreadList(email, inbox)?.threads.map((row) => row.id)).toEqual(
      Array.from({ length: 50 }, (_, i) => String(1000 + i)),
    );
    stop();
  });

  it("keeps live replies apart from trash and falls back to Gmail when history expires", async () => {
    const inbox = { kind: "label", labelId: "INBOX" } as const;
    const trash = { kind: "label", labelId: "TRASH" } as const;
    const stop = watchMailView(inbox);
    let historyId = "1";
    let lookups = 0;
    request.mockImplementation(async (_, options) => {
      const { path } = options!.body as { path: string };
      if (path.endsWith("/profile")) return { emailAddress: email, historyId };
      if (path.endsWith("/labels")) return { labels: [] };
      if (path.endsWith("/threads"))
        return { threads: ["a", "b"].map((id) => ({ id, historyId })) };
      if (path.endsWith("/history")) {
        lookups++;
        throw new Error("Missing history");
      }
      const id = path.split("/").at(-1)!;
      return {
        id,
        historyId,
        messages: [
          { id: "old" + id, threadId: id, labelIds: ["TRASH", "UNREAD"] },
          {
            id: "new" + id,
            threadId: id,
            labelIds: historyId === "1" ? ["INBOX", "UNREAD"] : ["INBOX"],
          },
        ],
      };
    });
    await refreshMailView(inbox);
    await refreshMailView(trash);
    expect(readThreadList(email, trash)?.threads.map((row) => row.lastMessageId)).toEqual([
      "olda",
      "oldb",
    ]);
    historyId = "42";
    await refreshMailView(inbox);
    expect(lookups).toBe(1);
    expect(
      readThreadList(email, inbox)?.threads.map((row) => [row.lastMessageId, row.labelIds]),
    ).toEqual([
      ["newa", ["INBOX"]],
      ["newb", ["INBOX"]],
    ]);
    stop();
  });

  it("queues a burst of label edits in order and abandons queued work on account change", async () => {
    const calls: string[] = [];
    let active = 0;
    let peak = 0;
    request.mockImplementation(async (_, options) => {
      const { path, query } = options!.body as { path: string; query: unknown };
      expect(query).toEqual({ fields: "id" });
      calls.push(path);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return { id: path.split("/").at(-2) };
    });
    const read = { removeLabelIds: ["UNREAD"] };
    const ids = Array.from({ length: 15 }, (_, i) => String(i));
    await Promise.all([
      ...ids.map((id) => changeThreadLabels(id, read)),
      changeThreadLabels("0", { addLabelIds: ["UNREAD"] }),
    ]);
    expect(peak).toBe(1);
    expect(calls).toEqual(
      [...ids, "0"].map((id) => "/gmail/v1/users/me/threads/" + id + "/modify"),
    );
    const last = changeThreadLabels("previous", read);
    clearPersonalMailbox();
    await expect(last).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toHaveLength(16);
  });

  it("combines adjacent label intents without crossing another conversation or losing a rollback", async () => {
    const changes: unknown[] = [];
    request.mockImplementation(async (_, options) => {
      const { path, body } = options!.body as { path: string; body: unknown };
      changes.push(body);
      return { id: path.split("/").at(-2) };
    });
    const read = { removeLabelIds: ["UNREAD"] };
    const unread = { addLabelIds: ["UNREAD"] };
    await Promise.all([
      changeThreadLabels("t", read),
      changeThreadLabels("t", { addLabelIds: ["STARRED"] }),
      changeThreadLabels("t", unread),
      changeThreadLabels("elsewhere", read),
      changeThreadLabels("t", read),
    ]);
    expect(changes).toEqual([{ addLabelIds: ["UNREAD", "STARRED"] }, read, read]);
    request.mockRejectedValueOnce(new TypeError("lost response"));
    const rollback: string[] = [];
    await Promise.all([
      changeThreadLabels("t", read).catch(() => rollback.push("first")),
      changeThreadLabels("t", unread).catch(() => rollback.push("second")),
    ]);
    expect(rollback).toEqual(["second", "first"]);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("refreshes a legacy draft row and removes just its discarded revision from pages and bodies", async () => {
    writeMailAccount(email);
    const inbox = { kind: "label", labelId: "INBOX" } as const;
    const drafts = { kind: "label", labelId: "DRAFT" } as const;
    const received = { ...message("received"), labelIds: ["INBOX"] };
    const draft = { ...message("old"), labelIds: ["DRAFT"] };
    const reply = { id: "t", historyId: "1", messages: [received, draft] };
    const alone = { id: "test", messages: [{ ...draft, id: "other", threadId: "test" }] };
    writeThreadBody(email, reply);
    writeThreadBody(email, alone);
    const summary = summarizeThread(reply, email);
    const page = { fetchedAt: 0, nextPageToken: undefined };
    const { draftMessageId: _, ...legacy } = summary;
    writeThreadList(email, { ...page, view: inbox, threads: [legacy] });
    request
      .mockResolvedValueOnce({ emailAddress: email, historyId: "1" })
      .mockResolvedValueOnce({ threads: [{ id: "t", historyId: "1" }] })
      .mockResolvedValueOnce({ labels: [] })
      .mockResolvedValueOnce(reply);
    await refreshMailView(inbox);
    expect(readThreadList(email, inbox)?.threads[0]?.draftMessageId).toBe("old");
    writeThreadList(email, {
      ...page,
      view: drafts,
      threads: [summary, summarizeThread(alone, email)],
    });
    removeDraftFromCache("other@example.org", "old");
    expect(readThreadBody(email, "t")).toBe(reply);
    removeDraftFromCache(email, "old");
    expect(readThreadBody(email, "t")?.messages).toEqual([received]);
    expect(readThreadList(email, inbox)?.threads[0]?.labelIds).toEqual(["INBOX"]);
    expect(readThreadList(email, drafts)?.threads.map((row) => row.id)).toEqual(["test"]);
    removeDraftFromCache(email, "other");
    expect(readThreadBody(email, "test")).toBeUndefined();
    expect(readThreadList(email, drafts)?.threads).toEqual([]);
    expect(readThreadBody(email, "t")?.messages).toEqual([received]);
  });

  it("keeps a personal first page through an outage and removes it when Gmail revokes the grant", async () => {
    const inbox = { kind: "label", labelId: "INBOX" } as const;
    writeMailAccount(email);
    const page = { view: inbox, threads: [], nextPageToken: undefined, fetchedAt: 0 };
    writeThreadList(email, page);
    request
      .mockRejectedValueOnce(new Error("Outage", { cause: { status: 502, code: "unavailable" } }))
      .mockRejectedValueOnce(
        new Error("Grant expired", { cause: { status: 502, code: "reconnect_required" } }),
      );
    await expect(currentMailbox()).rejects.toThrow("Outage");
    expect(readThreadList(email, inbox)).toBe(page);
    await expect(currentMailbox()).rejects.toThrow("Grant expired");
    expect(readThreadList(email, inbox)).toBeUndefined();
  });

  it("does not restore a discarded draft when a previous page finishes after the discard", async () => {
    const inbox = { kind: "label", labelId: "INBOX" } as const;
    const drafts = { kind: "label", labelId: "DRAFT" } as const;
    const old = Promise.withResolvers<unknown>();
    const started = Promise.withResolvers<void>();
    let reads = 0;
    let metadata = 0;
    request.mockImplementation(async (_, options) => {
      const { path, query } = options!.body as { path: string; query?: { labelIds?: string[] } };
      if (path.endsWith("/profile")) return { emailAddress: email, historyId: "1" };
      if (path.endsWith("/labels")) return { labels: [] };
      if (path.endsWith("/threads/t")) {
        metadata++;
        return { id: "t", historyId: "1", messages: [{ ...message("old"), labelIds: ["DRAFT"] }] };
      }
      if (query?.labelIds?.[0] === "DRAFT" && ++reads === 1) {
        started.resolve();
        return old.promise;
      }
      return { threads: [] };
    });
    const stop = watchMailView(inbox);
    const previous = refreshMailView(drafts);
    await started.promise;
    const fresh = refreshDrafts();
    old.resolve({ threads: [{ id: "t", historyId: "1" }] });
    await Promise.all([previous, fresh]);
    stop();
    expect(readThreadList(email, drafts)?.threads).toEqual([]);
    expect(reads).toBe(2);
    expect(metadata).toBe(0);
  });

  it("assigns interactive priority to visible mail, background priority to badges, and skips closed-mail INBOX counts when page 1 is unread", async () => {
    const inbox = { kind: "label", labelId: "INBOX" } as const;
    const priorities: { path: string; priority: string | undefined }[] = [];
    let unread = true;
    let historyId = "1";
    request.mockImplementation(async (_, options) => {
      const { path } = options!.body as { path: string };
      priorities.push({ path, priority: options?.priority });
      if (path.endsWith("/profile")) return { emailAddress: email, historyId };
      if (path.endsWith("/labels"))
        return {
          labels: [
            { id: "INBOX", name: "INBOX", type: "system" },
            { id: "Work", name: "Work", type: "user" },
          ],
        };
      if (path.includes("/labels/")) return { id: path.split("/").at(-1)!, threadsUnread: 3 };
      if (path.endsWith("/threads"))
        return { threads: [{ id: "t1", historyId }], nextPageToken: "more" };
      return {
        id: "t1",
        historyId,
        messages: [
          { id: "m1", threadId: "t1", labelIds: unread ? ["INBOX", "UNREAD"] : ["INBOX"] },
        ],
      };
    });

    const stop = watchMailView(inbox);
    await refreshMailView(inbox);
    stop();
    expect(new Map(priorities.map((call) => [call.path, call.priority]))).toEqual(
      new Map([
        ["/gmail/v1/users/me/profile", "interactive"],
        ["/gmail/v1/users/me/threads", "interactive"],
        ["/gmail/v1/users/me/threads/t1", "interactive"],
        ["/gmail/v1/users/me/labels", "background"],
        ["/gmail/v1/users/me/labels/INBOX", "background"],
        ["/gmail/v1/users/me/labels/Work", "background"],
      ]),
    );

    // With Mail closed (no watched views) and page 1 already unread, skip recounting INBOX.
    priorities.length = 0;
    historyId = "2";
    await syncMailInBackground();
    expect(priorities.every((call) => call.priority === "background")).toBe(true);
    expect(priorities.some((call) => call.path.endsWith("/labels/INBOX"))).toBe(false);

    // Once page 1 has no unread rows, still recount INBOX to detect older unread pages.
    priorities.length = 0;
    unread = false;
    historyId = "3";
    await syncMailInBackground();
    expect(priorities.some((call) => call.path.endsWith("/labels/INBOX"))).toBe(true);
  });

  it("caps serial Gmail history pages and requests 500 records per page with minimal fields", async () => {
    const inbox = { kind: "label", labelId: "INBOX" } as const;
    let historyId = "1";
    const historyQueries: unknown[] = [];
    let metadataCalls = 0;
    const ids = Array.from({ length: 20 }, (_, i) => `h-${i}`);
    request.mockImplementation(async (_, options) => {
      const { path, query } = options!.body as {
        path: string;
        query?: { pageToken?: string; maxResults?: number; fields?: string };
      };
      if (path.endsWith("/profile")) return { emailAddress: email, historyId };
      if (path.endsWith("/labels")) return { labels: [] };
      if (path.endsWith("/threads")) return { threads: ids.map((id) => ({ id, historyId })) };
      if (path.endsWith("/history")) {
        historyQueries.push(query);
        const page = Number(query?.pageToken ?? 0) + 1;
        return { historyId, history: [], nextPageToken: String(page) };
      }
      metadataCalls++;
      const id = path.split("/").at(-1)!;
      return { id, historyId, messages: [{ id: "m-" + id, threadId: id, labelIds: ["INBOX"] }] };
    });

    await refreshMailView(inbox);
    metadataCalls = 0;
    historyId = "999";
    await refreshMailView(inbox);

    expect(historyQueries).toHaveLength(5);
    expect(historyQueries[0]).toMatchObject({
      startHistoryId: "1",
      maxResults: 500,
      fields: expect.stringContaining("labelsAdded"),
    });
    expect(metadataCalls).toBe(20);
  });

  it("verifies new Inbox rows when only older summaries from Sent are available", async () => {
    const inbox = { kind: "label", labelId: "INBOX" } as const;
    const sent = { kind: "label", labelId: "SENT" } as const;
    let moved = false;
    const ids = ["a", "b"];
    const metadata: string[] = [];
    request.mockImplementation(async (_, options) => {
      const { path, query } = options!.body as {
        path: string;
        query?: { labelIds?: string[] };
      };
      if (path.endsWith("/profile"))
        return { emailAddress: email, historyId: moved ? "110" : "100" };
      if (path.endsWith("/labels")) return { labels: [] };
      if (path.endsWith("/threads"))
        return {
          threads:
            moved || query?.labelIds?.includes("SENT")
              ? ids.map((id) => ({ id, historyId: moved ? "110" : "10" }))
              : [],
        };
      if (path.endsWith("/history"))
        return {
          historyId: "110",
          history: [
            {
              id: "110",
              labelsAdded: ids.map((id) => ({
                message: { id: "m-" + id, threadId: id },
                labelIds: ["INBOX"],
              })),
            },
          ],
        };
      const id = path.split("/").at(-1)!;
      metadata.push(id);
      return {
        id,
        historyId: moved ? "110" : "10",
        messages: [{ id: "m-" + id, threadId: id, labelIds: moved ? ["INBOX"] : ["UNREAD"] }],
      };
    });

    await refreshMailView(sent);
    await refreshMailView(inbox);
    metadata.length = 0;
    moved = true;
    await refreshMailView(inbox);

    expect(metadata).toEqual(ids);
    expect(readThreadList(email, inbox)?.threads.map((row) => row.labelIds)).toEqual([
      ["INBOX"],
      ["INBOX"],
    ]);
  });

  it("keeps a short Inbox's next page when pagination overlaps a refresh", async () => {
    const inbox = { kind: "label", labelId: "INBOX" } as const;
    const refreshQueued = Promise.withResolvers<void>();
    const releaseRefresh = Promise.withResolvers<void>();
    let reads = 0;
    const threads = ["first", "second", "third"].map((id) => ({ id, historyId: "1" }));
    request.mockImplementation(async (_, options) => {
      const { path, query } = options!.body as { path: string; query?: { pageToken?: string } };
      if (path.endsWith("/profile")) return { emailAddress: email, historyId: "1" };
      if (path.endsWith("/labels")) return { labels: [] };
      if (path.endsWith("/threads")) {
        if (query?.pageToken === "more") return { threads: threads.slice(1) };
        if (++reads === 2) {
          refreshQueued.resolve();
          await releaseRefresh.promise;
        }
        return reads > 2 ? { threads } : { threads: threads.slice(0, 1), nextPageToken: "more" };
      }
      const id = path.split("/").at(-1)!;
      return { id, historyId: "1", messages: [{ id, threadId: id, labelIds: ["INBOX"] }] };
    });

    await refreshMailView(inbox);
    const refreshing = refreshMailView(inbox, true);
    await refreshQueued.promise;
    try {
      await loadMoreThreads(email, inbox);
    } finally {
      releaseRefresh.resolve();
    }
    await refreshing;

    expect(reads).toBe(3);
    expect(readThreadList(email, inbox)?.threads.map((row) => row.id)).toEqual(
      threads.map((row) => row.id),
    );
  });

  it("matches the primary Gmail address and rechecks a selected alias before sending", async () => {
    writeMailAccount(email);
    const signal = new AbortController().signal;
    const primary = { sendAsEmail: email, isPrimary: true };
    const alias = {
      sendAsEmail: "alias@example.org",
      verificationStatus: "accepted",
      signature: "<b>Lee</b>",
    };
    const pending = { sendAsEmail: "pending@example.org", verificationStatus: "pending" };
    request
      .mockResolvedValueOnce({ sendAs: [primary, alias, pending] })
      .mockResolvedValueOnce({ sendAs: [primary] });
    const senders = getGmailSenders(email, signal);
    await expect(getGmailSenders("someone@example.org", signal)).rejects.toThrow("current mailbox");
    await expect(senders).resolves.toEqual([primary, alias]);
    await expect(validateGmailSender(alias.sendAsEmail, signal)).rejects.toThrow("can’t send");
  });

  it("keeps Drive searches in the original mailbox and inserts only a file link", async () => {
    const signal = new AbortController().signal;
    request
      .mockResolvedValueOnce({ user: { emailAddress: "other@example.org" } })
      .mockResolvedValueOnce({ user: { emailAddress: email } })
      .mockResolvedValueOnce({
        files: [
          {
            id: "A_b-123",
            name: "Lee’s report",
            webViewLink: "https://example.org/?token=private",
          },
          { id: "123&authuser=wrong", name: "Other" },
        ],
      });
    await expect(openMailDrive(email, signal)).rejects.toThrow("different Google account");
    const search = await openMailDrive(email, signal);
    const page = await search("Lee's \\ report", undefined, signal);
    expect(page.files).toMatchObject([
      { name: "Lee’s report", url: "https://drive.google.com/open?id=A_b-123" },
    ]);
    expect(request.mock.calls[2]?.[1]?.body).toMatchObject({
      query: { q: expect.stringContaining("name contains 'Lee\\'s \\\\ report'") },
    });
    clearPersonalMailbox();
    await expect(search("another file", undefined, signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(request).toHaveBeenCalledTimes(3);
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

  it("repairs only the missing body on a first open and verifies the result", async () => {
    writeMailAccount(email);
    const first = message("a");
    const second = message("b");
    const meta = index("1", [first, second]);
    request
      .mockResolvedValueOnce({ ...meta, messages: [first, meta.messages[1]] })
      .mockResolvedValueOnce(meta)
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(meta);
    const thread = await loadThreadBody(email, "t");
    expect(thread.messages).toEqual([first, second]);
    expect(request.mock.calls[2]?.[1]?.body).toMatchObject({
      path: expect.stringMatching(/messages\/b$/),
    });
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("warms the seventh conversation in a visible folder with bounded reads, without marking mail read", async () => {
    writeMailAccount(email);
    const threads = Array.from({ length: 25 }, (_, i) => {
      const id = "t" + i;
      return {
        id,
        historyId: "1",
        messages: [{ ...message(id), threadId: id, labelIds: ["UNREAD"] }],
      };
    });
    let outstanding = 0;
    let peak = 0;
    request.mockImplementation(async (_, options) => {
      const { path, query } = options!.body as { path: string; query: { format: string } };
      expect(query.format).toBe("full");
      peak = Math.max(peak, ++outstanding);
      await Promise.resolve();
      outstanding--;
      return threads.find((row) => path.endsWith("/threads/" + row.id));
    });
    const signal = new AbortController().signal;
    const rows = threads.map((thread) => summarizeThread(thread, email));
    await prefetchMailView(email, rows, undefined, signal);
    expect(peak).toBe(2);
    expect(readThreadBody(email, "t6")?.messages?.[0]?.labelIds).toEqual(["UNREAD"]);
    expect(readThreadBody(email, "t24")).toBeUndefined();
    await prefetchMailView(email, rows, "t6", signal);
    expect(readThreadBody(email, "t8")).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(8);
    await loadThreadBody(email, "t24", signal);
    expect(readThreadBody(email, "t24")?.id).toBe("t24");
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
    const missing = { id: "b", threadId: "t" };
    request
      .mockResolvedValueOnce({ id: "t", messages: [missing] })
      .mockResolvedValueOnce(index("1", [missing]))
      .mockResolvedValueOnce(missing);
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
    labelIds: ["INBOX"],
    payload: {
      headers: [
        { name: "Message-Id", value: "<late@example.org>" },
        { name: "References", value: "<root@example.org> <parent@example.org>" },
      ],
    },
  };
  const root = {
    id: "abcdef",
    threadId,
    labelIds: ["SENT"],
    payload: { headers: [{ name: "Message-ID", value: "<root@example.org>" }] },
  };
  const later = {
    ...reply,
    id: "abcd",
    payload: { headers: [{ name: "Message-ID", value: "<Final@example.org>" }] },
  };
  const expectedEmail = (id: string) => ({
    kind: "email",
    id: "email:" + id + "@example.org",
    title: "Email conversation",
    url: "/mail?thread=" + threadId,
  });
  const resolve = (key: string) => resolveMailReference(key, new AbortController().signal);

  afterEach(() => {
    request.mockReset();
  });

  it("matches the delivered reply when a late recipient cannot prove access to the root", async () => {
    const key = mailReference(
      `https://mail.google.com/mail/?authuser=me%40example.org#all/${threadId}`,
    )!;
    expect(key).toBe(`gmail-thread:${threadId}`);
    expect(mailReference(`https://mail.google.com/mail/u/0/#inbox/${threadId}`)).toBe(key);
    expect(mailReference(`/mail?q=private&thread=${threadId}&signature=secret`)).toBe(key);
    expect(mailReference(`users/me/threads/${threadId}`)).toBe(key);
    const draft = { ...later, id: "dead", labelIds: ["DRAFT"] };
    request.mockResolvedValueOnce({ id: threadId, messages: [draft, reply] });
    const links = await resolve(key);
    expect(links).toEqual([expectedEmail("root"), expectedEmail("late")]);
    const other = summarizeThread(
      { id: "cafe", messages: [root, reply].map((message) => ({ ...message, threadId: "cafe" })) },
      "other@example.org",
    );
    expect(other.itemIds).toEqual(links.map((link) => link.id));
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

  it("recovers only the attached Gmail messages from sent chips, without titles or sibling IDs", async () => {
    const draft = {
      ...later,
      id: "dead",
      labelIds: ["DRAFT"],
      payload: { headers: [{ name: "Message-ID", value: "<draft@example.org>" }] },
    };
    const messages = [root, reply, later, draft].map((message) => ({
      ...parseMessage(message),
      subject: "Private subject",
      from: { name: "Sender", email: "sender@example.org" },
    }));
    const ref = gmailThreadRef(messages, threadId);
    const attach = async (selected: typeof messages) => {
      const object = await mailThreadObject(
        { messages: selected, myEmail: "private@example.org", ref },
        new AbortController().signal,
      );
      const record = workObjectRecord(object);
      if (!("payload" in record)) throw new Error("Missing message");
      return workObjectRefs(Option.getOrThrow(readWorkObject(record.payload)));
    };
    expect(await attach(messages)).toEqual([
      expectedEmail("root"),
      expectedEmail("Final"),
      expectedEmail("late"),
    ]);
    expect(await attach([messages[1]!])).toEqual([expectedEmail("root"), expectedEmail("late")]);
    expect(await attach([{ ...messages[1]!, messageId: undefined }])).toEqual([]);
  });

  it("requires the exact requested message to be a sent or received member of the returned thread", async () => {
    const key = mailReference(`/gmail/v1/users/me/messages/${messageId}`)!;
    const message = { id: messageId, threadId };
    request.mockResolvedValueOnce(message).mockResolvedValueOnce({
      id: threadId,
      messages: [root, { ...reply, payload: { headers: [reply.payload.headers[0]!] } }, later],
    });
    expect(await resolve(key)).toEqual([expectedEmail("root"), expectedEmail("late")]);
    expect(request.mock.calls[0]?.[1]?.body).toEqual({
      service: "gmail",
      path: `/gmail/v1/users/me/messages/${messageId}`,
      query: { format: "metadata", fields: "id,threadId" },
    });
    const other = { ...reply, id: "abcd" };
    for (const messages of [
      [other],
      [other, { ...reply, labelIds: ["DRAFT"] }],
      [root, { ...reply, labelIds: ["draft"] }],
      [root, { ...reply, payload: { headers: [reply.payload.headers[1]!] } }],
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
      [{ name: "Message-ID", value: "private@example.org" }],
      [{ name: "Message-ID", value: "<not..valid@example.org>" }],
      [{ name: "References", value: "<private@example.org>" }],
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

  it("bounds a page of long conversations to one presence batch and keeps the newest delivered replies", async () => {
    const messages = [
      root,
      ...Array.from({ length: 60 }, (_, i) => ({
        ...reply,
        id: String(i),
        payload: { headers: [{ name: "Message-ID", value: `<reply${i}@example.org>` }] },
      })),
      { ...reply, id: "dead", labelIds: ["DRAFT"] },
      {
        ...reply,
        id: "bad",
        payload: { headers: [...reply.payload.headers, ...later.payload.headers] },
      },
    ];
    const thread = { id: threadId, messages };
    const row = summarizeThread(thread, "owner@example.org");
    request.mockResolvedValueOnce(thread);
    const links = await resolve(`gmail-thread:${threadId}`);
    expect(links.map((link) => link.id)).toEqual(row.itemIds);
    expect(row.itemIds.length * 25).toBeLessThanOrEqual(200);
    expect(links.slice(0, 3)).toEqual([
      expectedEmail("root"),
      expectedEmail("reply59"),
      expectedEmail("reply58"),
    ]);
    expect(links).not.toContainEqual(expectedEmail("late"));
    expect(request).toHaveBeenCalledOnce();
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
    expect(
      activityItem(sharedThreadRef({ support: false }, shared, `/crm/threads/${shared}`))?.url,
    ).toBe(`/crm/threads/${shared}`);
  });

  it("checks Support permissions and uses only the approved mailbox without falling back to CRM", async () => {
    const url = `/mail?mailbox=support&thread=${shared}&q=secret`;
    const key = mailReference(url)!;
    expect(key).toBe(`support-mail:${shared}`);
    request.mockResolvedValueOnce({ accounts: [], support: null });
    expect(await resolve(key)).toEqual([]);
    expect(request).toHaveBeenCalledOnce();
    const support = "support@example.org";
    request.mockResolvedValueOnce({ accounts: [], support }).mockResolvedValueOnce({
      id: shared,
      next_page: "more",
      messages: [
        {
          id: "one",
          from: "secret",
          to: support,
          cc: "",
          reply_to: "",
          date: 1,
          subject: "private",
          snippet: "private",
        },
      ],
    });
    expect(
      await publishedItems([`Review [this case](${url}).`], [], new AbortController().signal),
    ).toEqual([
      {
        kind: "shared-mail",
        id: `shared-mail:${shared}`,
        title: "Shared conversation",
        url: "/mail?mailbox=support&thread=" + shared,
      },
    ]);
    expect(request.mock.calls[2]?.[1]?.body).toMatchObject({
      path: `/shared-mail/threads/${shared}`,
      query: { mailbox: support },
    });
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
      `/mail?mailbox=support&thread=${shared}&supportDraft=private`,
      `/mail?mailbox=support&thread=${shared}&label=DRAFT`,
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
    expect(teammate).toMatchObject({ mailbox: "lee@example.com", folder: "sent", support: false });
    expect(sharedMailbox(accounts, target("crm"))?.folder).toBe("all");
    const inbox = target("lee@example.com");
    inbox.set("label", "INBOX");
    expect(sharedMailbox(accounts, inbox)).toMatchObject({
      mailbox: "lee@example.com",
      folder: "inbox",
      search: "private query",
    });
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
    expect(row.itemIds).toEqual(["email:root@example.org", "email:reply@example.org"]);
    expect(
      gmailThreadRef([{ messageId: "<root@example.org>", references: undefined }], "other"),
    ).toEqual({
      id: row.itemIds[0],
      kind: "email",
      title: "Gmail conversation",
      url: "/mail?thread=other",
    });
    expect(summary([draft]).itemIds).toEqual([]);
    expect(summary([message("no-id", "customer@example.org", "me@example.org")]).itemIds).toEqual(
      [],
    );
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

describe("verifiedPage", () => {
  const view = { kind: "label", labelId: "INBOX" } as const;
  const thread = (id: string, date: number): ThreadSummary => ({
    id,
    itemIds: [],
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

  it("keeps the same list when all loaded rows and the cursor match", () => {
    const previous = { view, threads: [a, b, c], nextPageToken: "p2", fetchedAt: noon };
    const fresh = { view, threads: [a, b, c], nextPageToken: "p2" };
    expect(verifiedPage(previous, fresh, noon + 60_000)).toBe(previous);
  });

  it("discards stale rows and replaces the cursor even if the first page overlaps", () => {
    const previous = { view, threads: [b, c, d], nextPageToken: "p3", fetchedAt: noon };
    const fresh = { view, threads: [a, b], nextPageToken: "p2" };
    expect(verifiedPage(previous, fresh, noon)).toEqual({
      view,
      threads: [a, b],
      nextPageToken: "p2",
      fetchedAt: noon,
    });
  });

  it("restarts from the fresh page when the loaded pages can't continue", () => {
    const previous = { view, threads: [a, b, c, d], nextPageToken: undefined, fetchedAt: noon };
    const fresh = { view, threads: [a, b], nextPageToken: "p2" };
    expect(verifiedPage(previous, fresh, noon)).toEqual({ ...fresh, fetchedAt: noon });
    const last = { ...fresh, nextPageToken: undefined };
    expect(verifiedPage({ ...previous, nextPageToken: "p3" }, last, noon)).toEqual({
      ...last,
      fetchedAt: noon,
    });
  });
});
