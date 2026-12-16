import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { TeamSession } from "../team-sessions/teamSessionsApi";
import type { ItemRef } from "./itemRef";

vi.mock("../../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));

const ref = scopeThreadRef(EnvironmentId.make("office"), ThreadId.make("thread"));
const key = scopedThreadKey(ref);
const company = { id: "crm-company:1", kind: "crm-company", title: "Company" };
const contact = { id: "crm-person:2", kind: "crm-person", title: "Person" };
const agent = { id: "crm-person:3", kind: "crm-person", title: "Linked by MCP" };
const live = new Map([[key, "working" as const]]);
const credentials = "panther:titlecat-auth";
const refresh = { kind: "change", notice: { source: "presence", items: [] } } as const;
const offer: TeamSession = {
  id: `panther:${"a".repeat(32)}`,
  source: "panther",
  title: "Check the delayed payment",
  owner: "ana@example.test",
  author: "ana@example.test",
  tool: "panther",
  status: "idle",
  updatedAt: "2026-03-04T12:34:56Z",
  mine: false,
  canRevoke: false,
  following: false,
  offeredTo: "lee@example.test",
  indexing: false,
  messageCount: 1,
  version: 1,
};

function storage() {
  const values: Record<string, string> = {};
  return Object.assign(values, {
    getItem: (name: string) => values[name] ?? null,
    setItem(name: string, value: string) {
      values[name] = value;
    },
    removeItem(name: string) {
      delete values[name];
    },
  });
}

function login(sessionId: string) {
  localStorage.setItem(credentials, JSON.stringify({ sessionId, accessToken: "fixture" }));
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-03-04T12:34:56Z") });
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
  login("first");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function start() {
  vi.resetModules();
  vi.stubGlobal("window", new EventTarget());
  return import("./itemSessionsStore");
}

function api(handler: (path: string, index: number) => Response | Promise<Response>) {
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", (url: URL, init: RequestInit) => {
    if (init.method === "PUT" || init.method === "DELETE")
      writes.push(JSON.parse(String(init.body)));
    return handler(url.pathname.split("/").at(-1)!, writes.length);
  });
  return writes;
}

function receipt(items: readonly ItemRef[], privacy = false) {
  return Response.json({ ok: true, delta: true, private: privacy, items });
}

function session(items: readonly ItemRef[]) {
  return {
    ...ref,
    owner: "owner",
    ownerName: null,
    mine: true,
    status: "idle",
    title: "Linked thread",
    updatedAt: "2026-03-04T12:34:56Z",
    private: false,
    items,
  };
}

describe("Panther item session synchronization", () => {
  it.each([
    ["slack-message", 8, (index: number) => `slack:D2:1712345679.${100_000 + index}`],
    ["email", 12, (index: number) => `email:row${index}@example.test`],
  ] as const)(
    "rechecks visible %s links within the provider's limit",
    async (kind, limit, idAt) => {
      const store = await start();
      const items = Array.from({ length: limit + 1 }, (_, index) => ({
        id: idAt(index),
        kind,
        title: "Message",
      }));
      const calls: string[][] = [];
      vi.stubGlobal("fetch", (_url: URL, init: RequestInit) => {
        const { items: ids }: { items: string[] } = JSON.parse(String(init.body));
        calls.push(ids);
        return Response.json({
          sessions: [session(items.filter((item) => ids.slice(0, limit).includes(item.id)))],
        });
      });
      const releases = items.slice(0, limit).map((item) => store.holdItem(item.id));
      await vi.advanceTimersByTimeAsync(32);
      releases.push(store.holdItem(items[limit]!.id));
      await vi.advanceTimersByTimeAsync(32);
      for (const { id } of items) expect(store.readItemSessions(id)).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(31_000);
      store.routePresenceEvent(refresh);
      await vi.advanceTimersByTimeAsync(32);
      expect(calls.slice(2).map((ids) => ids.length)).toEqual([limit, 1]);
      for (const { id } of items) expect(store.readItemSessions(id)).toHaveLength(1);
      for (const release of releases) release();
    },
  );

  it("recovers omitted links after a completion without trusting the old access result", async () => {
    const store = await start();
    const message = { id: "slack:D2:1712345679.000200", kind: "slack-message", title: "Message" };
    const linked = {
      ...session([message]),
      mine: false,
      publicThreadId: `thread:${"a".repeat(32)}`,
    };
    let queries = 0;
    const writes = api(() => {
      queries += 1;
      return Response.json({
        sessions:
          queries === 1
            ? [{ ...linked, status: "working" }]
            : queries < 4
              ? []
              : [{ ...linked, settled: true }],
      });
    });
    const release = store.holdItem(message.id);
    await vi.advanceTimersByTimeAsync(32);
    expect(store.readItemSessions(message.id)[0]?.status).toBe("working");

    await vi.advanceTimersByTimeAsync(16_000);
    store.routePresenceEvent(refresh);
    await vi.advanceTimersByTimeAsync(32);
    expect(store.readItemSessions(message.id)).toEqual([]);
    await vi.advanceTimersByTimeAsync(332);
    expect(queries).toBe(3);
    expect(store.readItemSessions(message.id)).toEqual([]);
    await vi.advanceTimersByTimeAsync(15_032);
    expect(store.readItemSessions(message.id)).toMatchObject([{ ...linked, settled: true }]);
    expect(writes).toEqual([]);
    release();
  });

  it("cancels a recovery check when Slack confirms the message was deleted", async () => {
    const store = await start();
    const message = { id: "slack:D2:1712345679.000200", kind: "slack-message", title: "Message" };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ sessions: [session([message])] }))
      .mockImplementation(() => Response.json({ sessions: [] }));
    vi.stubGlobal("fetch", fetch);
    const release = store.holdItem(message.id);
    await vi.advanceTimersByTimeAsync(32);
    expect(store.readItemSessions(message.id)).toHaveLength(1);
    store.routePresenceEvent(refresh);
    await vi.advanceTimersByTimeAsync(32);
    expect(store.readItemSessions(message.id)).toEqual([]);
    store.routePresenceEvent({
      kind: "change",
      notice: {
        source: "slack",
        type: "message_deleted",
        channel: "D2",
        ts: "1712345679.000200",
        threadTs: null,
        user: null,
      },
    });
    await vi.advanceTimersByTimeAsync(16_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    release();
  });

  it("preloads one Slack message and reuses the result on first paint", async () => {
    const store = await start();
    const message = { id: "slack:D2:1712345679.000200", kind: "slack-message", title: "Message" };
    const pending = Promise.withResolvers<Response>();
    const fetch = vi.fn((_url: URL, init: RequestInit) => {
      expect(JSON.parse(String(init.body)).items).toEqual([message.id]);
      return pending.promise;
    });
    vi.stubGlobal("fetch", fetch);
    store.preloadItemSession(message.id);
    store.preloadItemSession(message.id);
    await vi.advanceTimersByTimeAsync(32);
    expect(fetch).toHaveBeenCalledTimes(1);
    const release = store.holdItem(message.id);
    pending.resolve(Response.json({ sessions: [session([message])] }));
    await vi.advanceTimersByTimeAsync(0);
    release();
    expect(store.readItemSessions(message.id)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(store.readItemSessions(message.id)).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("shows a verified Mail link immediately on return, then drops it on account change", async () => {
    const store = await start();
    const { accountChanged } = await import("../connections/accountChanges");
    const mail = { id: "email:owner@example.test:thread", kind: "email", title: "Mail" };
    const pending = Promise.withResolvers<Response>();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ sessions: [session([mail])] }))
      .mockReturnValueOnce(pending.promise)
      .mockImplementation(() => Response.json({ sessions: [] }));
    vi.stubGlobal("fetch", fetch);
    const leave = store.holdItem(mail.id);
    await vi.advanceTimersByTimeAsync(32);
    leave();
    expect(store.readItemSessions(mail.id)).toHaveLength(1);
    const returnToMail = store.holdItem(mail.id);
    await vi.advanceTimersByTimeAsync(32);
    expect(store.readItemSessions(mail.id)).toHaveLength(1);
    accountChanged("google");
    expect(fetch.mock.calls[1]?.[1].signal.aborted).toBe(true);
    expect(store.readItemSessions(mail.id)).toEqual([]);
    pending.resolve(Response.json({ sessions: [session([mail])] }));
    await vi.advanceTimersByTimeAsync(32);
    expect(store.readItemSessions(mail.id)).toEqual([]);
    returnToMail();
  });

  it("reuses verified Slack links only for the same account, even across a late refresh", async () => {
    const store = await start();
    const { clearSlackWorkspace } = await import("../slack/slackStore");
    const message = { id: "slack:C1:1712345678.000100", kind: "slack-message", title: "Message" };
    const reply = { ...message, id: "slack:D2:1712345679.000200" };
    const linked = session([message, reply]);
    const pending = Promise.withResolvers<Response>();
    const queries: string[][] = [];
    const signals: Array<AbortSignal | null | undefined> = [];
    vi.stubGlobal("fetch", (_url: URL, init: RequestInit) => {
      queries.push(JSON.parse(String(init.body)).items);
      signals.push(init.signal);
      if (queries.length === 2) return pending.promise;
      return Response.json({ sessions: queries.length <= 3 ? [linked] : [] });
    });
    const leave = store.holdItem(message.id);
    const leaveReply = store.holdItem(reply.id);
    await vi.advanceTimersToNextTimerAsync();
    expect(queries).toEqual([[message.id, reply.id]]);
    expect(store.readItemSessions(message.id)).toHaveLength(1);
    leave();
    leaveReply();
    const returnToMessage = store.holdItem(message.id);
    expect(store.readItemSessions(message.id)).toHaveLength(1);
    await vi.advanceTimersToNextTimerAsync();
    clearSlackWorkspace();
    expect(signals[1]?.aborted).toBe(true);
    expect(store.readItemSessions(message.id)).toEqual([]);
    returnToMessage();
    const secondMessage = store.holdItem(message.id);
    const second = store.holdItem(reply.id);
    expect(store.readItemSessions(reply.id)).toEqual([]);
    pending.resolve(Response.json({ sessions: [linked] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.readItemSessions(message.id)).toEqual([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(store.readItemSessions(reply.id)).toHaveLength(1);
    expect(queries).toEqual([[message.id, reply.id], [message.id], [message.id, reply.id]]);
    secondMessage();
    second();
    await vi.advanceTimersByTimeAsync(16_000);
    const afterExpiry = store.holdItem(reply.id);
    expect(store.readItemSessions(reply.id)).toEqual([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(store.readItemSessions(reply.id)).toEqual([]);
    afterExpiry();
  });

  it("keeps a deleted reply out of late queries without removing the parent or writing to history", async () => {
    const store = await start();
    const root = { id: "slack:C1:1712345678.000100", kind: "slack-message", title: "Message" };
    const reply = { ...root, id: "slack:C1:1712345679.000200" };
    const linked = session([root, reply]);
    const pending = Promise.withResolvers<Response>();
    let queries = 0;
    const writes = api(() =>
      ++queries === 2 ? pending.promise : Response.json({ sessions: [linked] }),
    );
    const leave = store.holdItem(root.id);
    const leaveReply = store.holdItem(reply.id);
    await vi.advanceTimersByTimeAsync(300);
    expect(store.readItemSessions(reply.id)).toHaveLength(1);
    store.routePresenceEvent(refresh);
    await vi.advanceTimersByTimeAsync(300);
    store.routePresenceEvent({
      kind: "change",
      notice: {
        source: "slack",
        type: "message_deleted",
        channel: "C1",
        ts: "1712345679.000200",
        threadTs: "1712345678.000100",
        user: null,
      },
    });
    expect(store.readItemSessions(reply.id)).toEqual([]);
    pending.resolve(Response.json({ sessions: [linked] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.readItemSessions(root.id)).toHaveLength(1);
    expect(store.readItemSessions(reply.id)).toEqual([]);
    store.reportLiveSessions(new Map());
    expect(store.readItemSessions(root.id)).toHaveLength(1);
    store.reportLiveSessions(new Map(), new Set([key]));
    expect(store.readItemSessions(root.id)).toEqual([]);
    expect(writes).toEqual([]);
    leave();
    leaveReply();
  });

  it("discards a late customer read across a handover and coalesces the change notices", async () => {
    const store = await start();
    const { acceptHandover, revokeTeamSession } = await import("../team-sessions/teamSessionsApi");
    const accepted = {
      ...offer,
      mine: true,
      owner: "lee@example.test",
      canRevoke: true,
      version: 2,
      offeredTo: null,
    };
    const row = {
      ...session([company]),
      mine: false,
      owner: offer.owner,
      title: null,
      environmentId: null,
      threadId: null,
      sharedSessionId: offer.id,
      checkpointTitle: offer.title,
    };
    const previous = Promise.withResolvers<Response>();
    const next = Promise.withResolvers<Response>();
    let queries = 0;
    api((path) => {
      if (path === "takeover") {
        return Response.json({
          session: accepted,
          viewer: accepted.owner,
          checkpoint: "Check the receipt.",
        });
      }
      if (path === "revoke") return Response.json({ ok: true });
      if (path === "query") {
        queries++;
        if (queries === 1) return Response.json({ sessions: [row] });
        if (queries === 2) return previous.promise;
        if (queries === 3) return next.promise;
      }
      return Response.json({ sessions: [] });
    });
    const release = store.holdItem(company.id);
    await vi.advanceTimersByTimeAsync(300);
    expect(store.readItemSessions(company.id)[0]?.owner).toBe(offer.owner);
    store.routePresenceEvent({ kind: "change", notice: { source: "team-threads" } });
    await vi.advanceTimersByTimeAsync(300);
    expect(queries).toBe(1);
    store.routePresenceEvent(refresh);
    await vi.advanceTimersByTimeAsync(300);
    await acceptHandover(offer, accepted.owner);
    expect(store.readItemSessions(company.id)).toEqual([]);
    store.routePresenceEvent(refresh);
    store.routePresenceEvent({
      kind: "change",
      notice: { source: "presence", items: [company.id] },
    });
    await vi.advanceTimersByTimeAsync(300);
    previous.resolve(Response.json({ sessions: [row] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.readItemSessions(company.id)).toEqual([]);
    next.resolve(
      Response.json({
        sessions: [{ ...row, owner: accepted.owner, mine: true, transferred: true }],
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(store.readItemSessions(company.id)[0]).toMatchObject({
      owner: accepted.owner,
      transferred: true,
    });
    expect(queries).toBe(3);

    await revokeTeamSession(accepted);
    expect(store.readItemSessions(company.id)).toEqual([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(queries).toBe(4);
    expect(store.readItemSessions(company.id)).toEqual([]);
    release();
  });

  it("refreshes a visible company after publishing or updating a checkpoint without the live feed", async () => {
    const store = await start();
    const { publishCheckpoint } = await import("../team-sessions/teamSessionsApi");
    const current = { ...offer, mine: true, canRevoke: true };
    let queries = 0;
    const row = session([company]);
    api((path) => {
      if (path === "query") {
        queries++;
        return Response.json({
          sessions:
            queries === 1
              ? [row]
              : [{ ...row, sharedSessionId: current.id, checkpointTitle: current.title }],
        });
      }
      return Response.json({ session: current });
    });
    const release = store.holdItem(company.id);
    await vi.advanceTimersByTimeAsync(300);
    expect(store.readItemSessions(company.id)[0]?.sharedSessionId).toBeUndefined();
    const input = { reviewed: true, checkpoint: "Check receipts.", offerTo: null };
    await publishCheckpoint({ threadRef: ref, title: current.title, requestId: "fixture" }, input);
    await vi.advanceTimersByTimeAsync(300);
    expect(store.readItemSessions(company.id)[0]?.sharedSessionId).toBe(current.id);
    await publishCheckpoint({ session: current }, { ...input, checkpoint: "Check all receipts." });
    await vi.advanceTimersByTimeAsync(300);
    expect(queries).toBe(3);
    expect(store.readItemSessions(company.id)[0]?.checkpointTitle).toBe(current.title);
    release();
  });

  it("clears unverified shares on permission loss and outages, and rechecks only visible items", async () => {
    const store = await start();
    const queries: string[][] = [];
    vi.stubGlobal("fetch", (url: URL, init: RequestInit) => {
      if (!url.pathname.endsWith("/query")) return Response.json({ sessions: [] });
      const { items }: { items: string[] } = JSON.parse(String(init.body));
      queries.push(items);
      if (queries.length === 2) return new Response(null, { status: 403 });
      if (queries.length === 3) return new Response(null, { status: 503 });
      return Response.json({
        sessions: [
          {
            ...session([company, contact]),
            sharedSessionId: offer.id,
            checkpointTitle: offer.title,
          },
        ],
      });
    });
    const releaseCompany = store.holdItem(company.id);
    const releaseContact = store.holdItem(contact.id);
    await vi.advanceTimersByTimeAsync(300);
    expect(store.readItemSessions(company.id)[0]?.checkpointTitle).toBe(offer.title);
    store.routePresenceEvent({
      kind: "change",
      notice: { source: "presence", items: [company.id] },
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(store.readItemSessions(company.id)).toEqual([]);
    expect(store.readItemSessions(contact.id)).toEqual([]);
    releaseCompany();
    await vi.advanceTimersByTimeAsync(60_000);
    store.sendHeartbeats();
    await vi.advanceTimersByTimeAsync(300);
    expect(store.readItemSessions(contact.id)).toEqual([]);
    store.refreshPresence();
    await vi.advanceTimersByTimeAsync(300);
    expect(store.readItemSessions(contact.id)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(180_000);
    store.sendHeartbeats();
    await vi.advanceTimersByTimeAsync(300);
    expect(queries).toEqual([
      [company.id, contact.id],
      [company.id],
      [contact.id],
      [contact.id],
      [contact.id],
    ]);
    releaseContact();
    expect(store.readItemSessions(contact.id)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(store.readItemSessions(contact.id)).toEqual([]);
    store.sendHeartbeats();
    await vi.advanceTimersByTimeAsync(300);
    expect(queries).toHaveLength(5);
  });

  it("makes a first private message sticky without ever transmitting an item or a local title", async () => {
    const store = await start();
    const writes = api((path) =>
      path === "mine" ? Response.json({ sessions: [session([agent])] }) : receipt([], true),
    );
    store.makeItemSessionPrivate(ref);
    store.linkItemsToSession(ref, [company], "explicit");
    await vi.advanceTimersByTimeAsync(0);
    await store.loadMySessions();
    store.reportLiveSessions(live);
    store.sendHeartbeats();
    store.forgetSession(key);
    store.linkItemsToSession(ref, [company], "explicit");
    await vi.advanceTimersByTimeAsync(0);
    expect(store.readMySessions().get(key)).toMatchObject({ private: true, items: [] });
    expect(writes).toEqual([
      {
        ...ref,
        private: true,
        privateChange: expect.stringMatching(/^[0-9a-f]{32}$/),
        privateRetry: false,
        title: "Private thread",
        status: "idle",
        addItems: [],
        removeIds: [],
      },
    ]);
  });

  it("preserves agent links and later clicks through a delayed write and a stale /mine response", async () => {
    const store = await start();
    const read = Promise.withResolvers<Response>();
    const gate = Promise.withResolvers<Response>();
    const writes = api((path, index) => {
      if (path === "mine") return read.promise;
      if (index === 1) return gate.promise;
      return receipt([agent, contact]);
    });
    const load = store.loadMySessions();
    store.reportLiveSessions(live);
    store.linkItemsToSession(
      ref,
      [{ ...company, snippet: "Local body", group: "private" }],
      "explicit",
    );
    store.unlinkItemsFromSession(ref, [company.id]);
    store.linkItemsToSession(ref, [contact], "explicit");
    gate.resolve(receipt([agent, company]));
    await vi.advanceTimersByTimeAsync(0);
    read.resolve(Response.json({ sessions: [session([company])] }));
    await load;
    expect(store.readMySessions().get(key)?.items).toEqual([agent, contact]);
    const publicFields = { ...ref, title: "Linked thread", status: "working", private: false };
    expect(writes).toEqual([
      { ...publicFields, addItems: [company], removeIds: [] },
      { ...publicFields, addItems: [contact], removeIds: [company.id] },
    ]);
    store.reportLiveSessions(new Map());
    store.sendHeartbeats();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(2);
  });

  it("respects an unlink through a late automatic match, a repeated read and an explicit reattachment", async () => {
    const store = await start();
    const writes = api((_, count) => receipt(count === 2 ? [] : [company]));
    store.linkItemsToSession(ref, [company], "explicit");
    await vi.advanceTimersByTimeAsync(0);
    store.linkItemsToSession(ref, [company], "automatic");
    expect(writes).toHaveLength(1);
    store.unlinkItemsFromSession(ref, [company.id]);
    store.linkItemsToSession(ref, [company], "automatic");
    await vi.advanceTimersByTimeAsync(0);
    store.linkItemsToSession(ref, [company], "automatic");
    expect(writes).toHaveLength(2);
    expect(store.readMySessions().has(key)).toBe(false);
    store.linkItemsToSession(ref, [company], "explicit");
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(3);
    expect(store.readMySessions().get(key)?.items).toEqual([company]);
  });

  it("unlinks every verified Gmail copy together and ignores late automatic aliases", async () => {
    const store = await start();
    const mail = { kind: "email", title: "Email", url: "/mail?thread=14d" };
    const root = { ...mail, id: "email:root@example.test" };
    const reply = { ...mail, id: "email:reply@example.test" };
    const writes = api((_, count) => receipt(count === 1 ? [root, reply] : []));
    store.linkItemsToSession(ref, [root, reply], "automatic");
    await vi.advanceTimersByTimeAsync(0);
    expect(writes[0]).toMatchObject({ automaticIds: [root.id, reply.id] });
    store.unlinkItemsFromSession(ref, [reply.id]);
    await vi.advanceTimersByTimeAsync(0);
    store.linkItemsToSession(ref, [{ ...mail, id: "email:late@example.test" }], "automatic");
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({ removeIds: [reply.id, root.id] });
    expect(store.readMySessions().has(key)).toBe(false);
  });

  it("groups a verified Slack reply during repair and keeps an earlier unlink through late resolution", async () => {
    const store = await start();
    const root = {
      kind: "slack-message",
      title: "Slack message",
      id: "slack:D2:1712345678.000100",
    };
    const exact = { ...root, id: "slack:D2:1712345678.000200" };
    const reply = { ...exact, slackRootId: root.id };
    const writes = api((_, count) =>
      receipt(count === 1 ? [exact] : count === 2 ? [reply, root] : []),
    );
    store.linkItemsToSession(ref, [exact], "explicit");
    await vi.advanceTimersByTimeAsync(0);
    store.linkItemsToSession(ref, [reply, root], "automatic");
    await vi.advanceTimersByTimeAsync(0);
    expect(writes[1]).toMatchObject({ addItems: [reply, root] });
    store.unlinkItemsFromSession(ref, [root.id]);
    await vi.advanceTimersByTimeAsync(0);
    expect(writes[2]).toMatchObject({ removeIds: [root.id, reply.id] });
    store.linkItemsToSession(ref, [reply, root], "automatic");
    expect(store.readMySessions().has(key)).toBe(false);
    expect(writes).toHaveLength(3);
  });

  it("retries removal of the last known link as a delta and never resurrects it on a heartbeat", async () => {
    const store = await start();
    const writes = api((path, index) => {
      if (path === "mine") return Response.json({ sessions: [session([company])] });
      if (index === 1) return new Response(null, { status: 503 });
      return receipt(index === 2 ? [agent] : []);
    });
    await store.loadMySessions();
    store.unlinkItemsFromSession(ref, [company.id]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.readMySessions().get(key)?.items).toEqual([agent]);
    store.reportLiveSessions(live);
    await vi.advanceTimersByTimeAsync(0);
    store.sendHeartbeats();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(3);
    expect(writes[1]).toEqual(writes[0]);
    expect(writes[1]).toMatchObject({ addItems: [], removeIds: [company.id] });
    expect(writes[2]).toMatchObject({ addItems: [], removeIds: [] });
    expect(store.readMySessions().has(key)).toBe(false);
  });

  it("withdraws an edit in flight and ignores a late public receipt", async () => {
    const store = await start();
    const gate = Promise.withResolvers<Response>();
    const writes = api((_, index) => (index === 1 ? gate.promise : receipt([], true)));
    store.reportLiveSessions(live);
    store.linkItemsToSession(ref, [company], "explicit");
    await vi.advanceTimersByTimeAsync(0);
    expect(store.isPrivateItemSession(ref)).toBe(false);
    store.makeItemSessionPrivate(ref);
    await vi.advanceTimersByTimeAsync(0);
    gate.resolve(receipt([agent, company]));
    await vi.advanceTimersByTimeAsync(0);
    store.linkItemsToSession(ref, [contact], "explicit");
    store.sendHeartbeats();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.readMySessions().get(key)).toMatchObject({ private: true, items: [] });
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({
      ...ref,
      private: true,
      privateChange: expect.stringMatching(/^[0-9a-f]{32}$/),
      privateRetry: false,
      title: "Private thread",
      status: "idle",
      addItems: [],
      removeIds: [],
    });
  });

  it("reconciles cached activity with the returning owner and a later private marker", async () => {
    const store = await start();
    const release = store.holdItem(company.id);
    const linked = { ...session([company]), settled: true };
    let hidden = false;
    const writes = api((path) =>
      Response.json({
        sessions: [path === "mine" && hidden ? { ...session([]), private: true } : linked],
      }),
    );
    await vi.advanceTimersByTimeAsync(300);
    await store.loadMySessions();
    expect(store.readItemSessions(company.id)[0]?.settled).toBe(true);
    const idle = new Map([[key, "idle" as const]]);
    store.reportLiveSessions(idle);
    expect(store.readItemSessions(company.id)[0]?.settled).toBe(false);
    store.reportLiveSessions(idle, new Set(), new Set([key]));
    expect(store.readItemSessions(company.id)[0]?.settled).toBe(true);
    hidden = true;
    await store.loadMySessions();
    expect(store.readItemSessions(company.id)).toEqual([]);
    store.refreshPresence();
    store.linkItemsToSession(ref, [contact], "explicit");
    await vi.advanceTimersByTimeAsync(300);
    expect(store.readItemSessions(company.id)).toEqual([]);
    expect(writes).toEqual([]);
    release();
  });

  it("deletes only confirmed deleted threads, after any in-flight addition", async () => {
    const store = await start();
    const gate = Promise.withResolvers<Response>();
    const writes = api((_, index) => (index === 1 ? gate.promise : Response.json({ ok: true })));
    store.reportLiveSessions(live);
    store.linkItemsToSession(ref, [company], "explicit");
    await vi.advanceTimersByTimeAsync(0);
    store.reportLiveSessions(new Map(), new Set([key]));
    store.linkItemsToSession(ref, [contact], "explicit");
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(1);
    gate.resolve(receipt([company]));
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(ref);
    expect(store.readMySessions().has(key)).toBe(false);
  });

  it("coalesces agent updates that arrive during an outstanding /mine read", async () => {
    const store = await start();
    const gate = Promise.withResolvers<Response>();
    const replies = vi.fn(async () => Response.json({ sessions: [session([agent])] }));
    api(() => replies());
    replies.mockImplementationOnce(() => gate.promise);
    const load = store.loadMySessions();
    for (let i = 0; i < 10; i++) {
      store.routePresenceEvent({
        kind: "change",
        notice: { source: "presence", items: [agent.id] },
      });
    }
    await vi.advanceTimersByTimeAsync(0);
    gate.resolve(Response.json({ sessions: [] }));
    await load;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.readMySessions().get(key)?.items).toEqual([agent]);
    expect(replies).toHaveBeenCalledTimes(2);
  });

  it("fails closed on an incomplete acknowledgement without replacing links or retrying endlessly", async () => {
    const store = await start();
    const writes = api((path) => Response.json(path === "mine" ? { sessions: [] } : { ok: true }));
    store.linkItemsToSession(
      ref,
      [{ id: "crm-issue:1", kind: "crm-issue", staffWide: true, title: "Company issue" }],
      "explicit",
    );
    await vi.advanceTimersByTimeAsync(600_000);
    expect(writes).toHaveLength(4);
    for (const body of writes) {
      expect(body).toMatchObject({
        addItems: [{ id: "crm-issue:1", kind: "crm-issue", title: "Company issue" }],
        removeIds: [],
      });
      expect(body).not.toHaveProperty("items");
    }
    expect(store.readMySessions().has(key)).toBe(false);
  });

  it("persists only pending privacy identifiers for this login and drops late data at sign-out", async () => {
    const store = await start();
    const writes = api(() => new Response(null, { status: 503 }));
    store.makeItemSessionPrivate(ref);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(writes).toHaveLength(4);
    expect(JSON.stringify(writes)).not.toContain("Restricted case");
    const keys = () =>
      Object.keys(localStorage).filter((name) => name.startsWith("panther:pending-private:"));
    expect(keys()).toHaveLength(1);
    expect(keys()[0]).not.toContain("Restricted case");
    login("second");
    const other = await start();
    expect(other.isPrivateItemSession(ref)).toBe(false);
    login("first");
    const resumed = await start();
    expect(resumed.isPrivateItemSession(ref)).toBe(true);
    const gate = Promise.withResolvers<Response>();
    const pending = api(() => gate.promise);
    resumed.retryPrivateMarkers();
    await vi.advanceTimersByTimeAsync(0);
    const { signOutOfTitlecat } = await import("../titlecat/titlecatAdmin");
    signOutOfTitlecat();
    gate.resolve(receipt([], true));
    await vi.advanceTimersByTimeAsync(0);
    expect(keys()).toHaveLength(0);
    expect(resumed.readMySessions().size).toBe(0);
    expect(pending).toHaveLength(1);
  });

  it("does not undo a confirmed share when an earlier private owner listing arrives late", async () => {
    const store = await start();
    const read = Promise.withResolvers<Response>();
    api((path) => (path === "mine" ? read.promise : receipt([], true)));
    store.makeItemSessionPrivate(ref);
    await vi.advanceTimersByTimeAsync(0);
    const loading = store.loadMySessions();
    store.confirmedTeamShare(ref);
    read.resolve(Response.json({ sessions: [{ ...session([]), private: true }] }));
    await loading;
    expect(store.isPrivateItemSession(ref)).toBe(false);
    expect(store.readMySessions().has(key)).toBe(false);
  });

  it.each([true, false])(
    "resumes a reversal after restart only for its own withdrawal (same decision %s)",
    async (same) => {
      const store = await start();
      const visibility = await import("../capture/threadVisibility");
      const gate = Promise.withResolvers<Response>();
      const writes = api(() => gate.promise);
      store.makeItemSessionPrivate(ref);
      const unused = vi.fn();
      await visibility.requestTeamShare(ref, unused);
      await vi.advanceTimersByTimeAsync(0);
      const change = (writes[0] as { privateChange: string }).privateChange;
      const resumed = await start();
      const fresh = await import("../capture/threadVisibility");
      const version = "a".repeat(64);
      const retries = api(() =>
        Response.json({
          ok: true,
          delta: true,
          private: true,
          items: [],
          privateChange: same ? change : "b".repeat(32),
          privateVersion: version,
        }),
      );
      const published = vi.fn();
      fresh.resumeTeamShares(
        async (target, signal, approve) => {
          if (approve(version)) {
            published(target);
            fresh.confirmedTeamShare(target, signal);
          }
          return undefined;
        },
        () => true,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(retries).toEqual([
        expect.objectContaining({ privateChange: change, privateRetry: true }),
      ]);
      expect(published).toHaveBeenCalledTimes(same ? 1 : 0);
      expect(unused).not.toHaveBeenCalled();
      expect(resumed.isPrivateItemSession(ref)).toBe(!same);
      expect(resumed.isPrivateWithdrawalPending(ref)).toBe(false);
      expect(
        Object.keys(localStorage).some((name) => name.startsWith("panther:pending-private:")),
      ).toBe(false);
      gate.resolve(receipt([], true));
      await vi.advanceTimersByTimeAsync(0);
    },
  );

  it("expires a silent teammate and only rechecks the affected visible item", async () => {
    const store = await start();
    const queries: string[][] = [];
    vi.stubGlobal("fetch", (_url: URL, init: RequestInit) => {
      queries.push(JSON.parse(String(init.body)).items);
      return Response.json({
        sessions: [{ ...session([company]), mine: false, status: "working" }],
      });
    });
    const releaseCompany = store.holdItem(company.id);
    const releaseContact = store.holdItem(contact.id);
    await vi.advanceTimersByTimeAsync(300);
    expect(store.readItemSessions(company.id)[0]?.status).toBe("working");
    await vi.advanceTimersByTimeAsync(180_000);
    expect(store.readItemSessions(company.id)[0]?.status).toBe("idle");
    expect(queries).toEqual([[company.id, contact.id], [company.id]]);
    releaseCompany();
    releaseContact();
  });
});
