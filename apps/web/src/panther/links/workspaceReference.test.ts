import { TITLECAT_ADMIN_HOSTNAME, TITLECAT_SLACK_WORKSPACE_URL } from "@t3tools/shared/forkBrand";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "../../lib/storage";
import * as slack from "../slack/slackStore";
import { activityItem } from "./itemRef";
import { publishedItems } from "./publishedItems";
import { resolveWorkspaceReference, workspaceReference } from "./workspaceReference";

const uuid = "12345678-9abc-4def-9123-456789abcdef";
const other = "abcdef01-2345-4678-9012-3456789abcde";
const crm = `https://${TITLECAT_ADMIN_HOSTNAME}/internal/crm`;
const permalink = `${TITLECAT_SLACK_WORKSPACE_URL}archives/C123/p1712345680000200`;
const client = "https://app.slack.com/client/T1/C123";
const root = "1712345678.000100";
const reply = "1712345680.000200";
const selected = {
  ok: true,
  channel: "C123",
  type: "message",
  message: { type: "message", ts: reply, thread_ts: root, text: "Confidential text" },
};
const identity = {
  team_id: "T1",
  user_id: "U1",
  team: "Work",
  user: "Test",
  url: TITLECAT_SLACK_WORKSPACE_URL,
};
const channel = { id: "C123", name: "orders", is_channel: true, is_private: false };
const directory = {
  verified: true,
  identity,
  users: new Map(),
  bots: new Map(),
  conversations: [channel],
  conversationsById: new Map([[channel.id, channel]]),
};

function fixture(response: (path: string, query: unknown) => Response | Promise<Response>) {
  const storage = createMemoryStorage();
  storage.setItem(
    "panther:titlecat-auth",
    JSON.stringify({ sessionId: "test", accessToken: "fixture" }),
  );
  vi.stubGlobal("localStorage", storage);
  const requests: string[] = [];
  vi.stubGlobal("fetch", (_url: URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { path: string; query: unknown };
    requests.push(body.path);
    return response(body.path, body.query);
  });
  return requests;
}

afterEach(() => {
  slack.clearSlackWorkspace();
  vi.unstubAllGlobals();
});

const resolve = (token: string) =>
  resolveWorkspaceReference(workspaceReference(token)!, new AbortController().signal);

describe("exact workspace references", () => {
  it("reduces equivalent links to the same IDs without retaining unrelated URL fields", () => {
    expect(workspaceReference("tit-123")).toBe("crm-issue:TIT-123");
    expect(workspaceReference("/crm/issues/TIT-123?token=secret")).toBe(
      workspaceReference("tit-123"),
    );
    expect(workspaceReference(`${crm}?signature=secret&issue=tit-123#secret`)).toBe(
      "crm-issue:TIT-123",
    );
    expect(workspaceReference(`/crm/companies/${uuid.toUpperCase()}/?tab=people`)).toBe(
      `crm-company:${uuid}`,
    );
    expect(workspaceReference(`${crm}?person=${uuid}&token=secret`)).toBe(`crm-person:${uuid}`);
    expect(workspaceReference(`${permalink}?token=secret#secret`)).toBe(`slack:C123:${reply}`);
    expect(workspaceReference("/slack?c=C123&at=p1712345680000200")).toBe(
      workspaceReference(permalink),
    );
    expect(workspaceReference("/slack?msg=1712345680.0002&c=C123")).toBe(
      workspaceReference(permalink),
    );
  });

  it("rejects untagged, ambiguous and foreign identifiers before any lookup", async () => {
    const requests = fixture(() => Response.json({}));
    for (const token of [
      "See TIT-123",
      "TIT-123@example.test",
      "TIT-01",
      "TIT-1234567890123",
      uuid,
      "#orders",
      "/crm/people/pat@example.test",
      "/crm/issues/TIT-123/extra",
      "/crm/../crm/issues/TIT-123",
      `${crm}?company=${uuid}&issue=TIT-123`,
      `${crm}?issue=TIT-123&issue=TIT-456`,
      `${crm}?q=TIT-123`,
      `https://other.example.test/crm/issues/${uuid}`,
      permalink.replace("https:", "http:"),
      permalink.replace("https://", "https://user@"),
      permalink.replace(".com/", ".com.example.test/"),
      permalink.replace("C123", "U123"),
      `${permalink}?cid=C456`,
      client,
      `${client}/thread/C456-${root}`,
      `${client}/thread/C123-${root}/${reply}`,
      `${client}/${reply}?cid=C456`,
      `${permalink}?token=${"x".repeat(4096)}`,
      "/slack?c=C123",
      `/slack?c=C123&c=C456&at=${reply}`,
      `/slack?c=C123&at=${reply}&msg=${root}`,
    ])
      expect(workspaceReference(token), token).toBeNull();
    for (const key of [
      "crm-issue:../TIT-123",
      `crm-company:${uuid}:secret`,
      `slack:C123:${reply}:secret`,
      "slack:D123:1712345680.12",
      "slack:G123:01712345680.000200",
    ]) {
      expect(await resolveWorkspaceReference(key, new AbortController().signal)).toEqual([]);
    }
    expect(requests).toEqual([]);
  });

  it("combines exact employee mentions and a read receipt without probing quotes, duplicates or ambiguous links", async () => {
    const readKey = "crm-company:" + uuid;
    const calls = fixture(() => Response.json({ company: { id: uuid, name: "Sensitive name" } }));
    const signal = new AbortController().signal;
    const note = "Please check [this account](/crm/companies/" + uuid + ") and confirm.";
    const examples = [
      "https://other.invalid/?name=TIT-1",
      "> TIT-27",
      "`TIT-999`",
      "~~~js\nTIT-42\n~~~",
      "https://example.test/\u0060",
    ];
    expect(await publishedItems(examples, [], signal)).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(await publishedItems([note, ...examples], [readKey], signal)).toEqual([
      { id: readKey, kind: "crm-company", title: "CRM company" },
    ]);
    expect(calls).toEqual(["/companies/" + uuid]);
    expect(await publishedItems([], [readKey], signal)).toHaveLength(1);
    expect(await publishedItems([], [readKey], AbortSignal.abort())).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it("keeps all verified references beyond the first three and retries only unavailable lookups", async () => {
    const ids = ["1", "2", "3", "4", "5"].map((n) => uuid.slice(0, -1) + n);
    const calls = fixture((path) => {
      const id = path.split("/").at(-1);
      return id === ids[2]
        ? new Response("", { status: 503 })
        : Response.json({ company: { id, name: "Customer" } });
    });
    const retry = vi.fn();
    const refs = await publishedItems(
      [
        ids
          .slice(0, 4)
          .map((id) => "/crm/companies/" + id)
          .join(" "),
      ],
      ["crm-company:" + ids[4], "crm-company:" + ids[0]],
      new AbortController().signal,
      retry,
    );
    expect(calls).toHaveLength(5);
    expect(refs.map((ref) => ref.id).sort()).toEqual(
      ids.filter((id) => id !== ids[2]).map((id) => "crm-company:" + id),
    );
    expect(retry).toHaveBeenCalledWith(["crm-company:" + ids[2]]);
  });

  it("links only a staff-wide issue whose ID or identifier matches the request", async () => {
    const issue = {
      id: uuid,
      identifier: "TIT-123",
      staffWide: true,
      title: "Customer information",
      description: "Private details",
      url: "https://example.test",
      priority: 1,
      teamId: "team",
      state: { id: null, type: null, name: null, color: null },
      project: null,
      assignee: null,
      labels: { nodes: [] },
      dueDate: null,
      createdAt: null,
      updatedAt: null,
      version: 1,
    };
    const serve = (override: Record<string, unknown>) =>
      fixture(() => Response.json({ issue: { ...issue, ...override }, companyIds: [other] }));
    serve({});
    const expected = [
      { id: `crm-issue:${uuid}`, kind: "crm-issue", staffWide: true, title: "TIT-123" },
    ];
    expect(await resolve("tit-123")).toEqual(expected);
    expect(await resolve(`/crm/issues/${uuid}`)).toEqual(expected);
    expect(await resolve(`/crm/issues/${other}`)).toEqual([]);
    for (const override of [
      { staffWide: false },
      { staffWide: undefined },
      { identifier: "TIT-124" },
      { id: "TIT-123" },
    ]) {
      serve(override);
      expect(await resolve("TIT-123")).toEqual([]);
    }
  });

  it("checks explicitly tagged people and companies without exposing names, addresses or related items", async () => {
    fixture((path) => {
      if (path === `/companies/${uuid}`)
        return Response.json({ company: { id: uuid, name: "Example" } });
      if (path.startsWith("/people/"))
        return Response.json({
          person: {
            id: other,
            name: "Test",
            title: null,
            email: "pat@example.test",
            companyId: uuid,
          },
          company: null,
          activities: [],
        });
      return Response.json({}, { status: 403 });
    });
    expect(await resolve(`${crm}?company=${uuid}`)).toEqual([
      { id: `crm-company:${uuid}`, kind: "crm-company", title: "CRM company" },
    ]);
    expect(await resolve(`/crm/people/${other}`)).toEqual([
      { id: `crm-person:${other}`, kind: "crm-person", title: "CRM contact" },
    ]);
    expect(await resolve(`/crm/people/${uuid}`)).toEqual([]);
    expect(await resolve(`/crm/companies/${other}`)).toEqual([]);
  });

  it("links an exact Slack reply and only the parent Slack confirms, even without a pasted hint", async () => {
    using _cached = vi.spyOn(slack, "readSlackDirectory").mockReturnValue(directory);
    const requests = fixture((_path, query) => {
      expect(query).toEqual({ channel: channel.id, timestamp: reply });
      return Response.json(selected);
    });
    const message = (ts: string) => ({
      id: `slack:C123:${ts}`,
      kind: "slack-message",
      title: "Slack message",
      staffWide: true,
    });
    const forged = `${permalink}?thread_ts=1700000000.123456&cid=C123&token=secret`;
    const linked = [{ ...message(reply), slackRootId: message(root).id }, message(root)];
    expect(await resolve(forged)).toEqual(linked);
    expect(await resolve(permalink)).toEqual(linked);
    expect(requests).toEqual(["reactions.get", "reactions.get"]);
    for (const thread_ts of [undefined, reply, "secret", "1712345680.000201"]) {
      fixture(() => Response.json({ ...selected, message: { ...selected.message, thread_ts } }));
      expect(await resolve(forged)).toEqual([message(reply)]);
    }
  });

  it("checks a batch of Slack client message and thread links against the connected team once", async () => {
    using _cached = vi.spyOn(slack, "readSlackDirectory").mockReturnValue(null);
    const calls = fixture((path, query) => {
      if (path === "auth.test") return Response.json(identity);
      const { timestamp } = query as { timestamp: string };
      return Response.json({ ...selected, message: { ...selected.message, ts: timestamp } });
    });
    const signal = new AbortController().signal;
    const links = [
      `${client}/${reply}`,
      `${client}/thread/C123-${root}`,
      `${client.replace("T1", "T2")}/${reply}`,
    ];
    const refs = await publishedItems([links.join(" ")], [], signal);
    expect(refs.map(({ id }) => id).sort()).toEqual([`slack:C123:${root}`, `slack:C123:${reply}`]);
    expect(calls).toEqual(["auth.test", "reactions.get", "reactions.get"]);
  });

  it.each(["C123", "D123", "G123"])(
    "keeps an authorized non-public link generic (%s)",
    async (id) => {
      using _cached = vi.spyOn(slack, "readSlackDirectory").mockReturnValue({
        ...directory,
        conversationsById: new Map([[id, { id, name: "Sensitive channel", is_private: true }]]),
      });
      const requests = fixture(() => Response.json({ ...selected, channel: id }));
      const refs = await resolve(permalink.replace("C123", id));
      expect(refs).toEqual(
        [reply, root].map((ts) => ({
          id: `slack:${id}:${ts}`,
          ...(ts === reply ? { slackRootId: `slack:${id}:${root}` } : {}),
          kind: "slack-message",
          title: "Slack message",
        })),
      );
      expect(
        refs.map((ref) =>
          activityItem({ ...ref, title: "Hidden", url: "/secret", snippet: "Hidden" }),
        ),
      ).toEqual(refs);
      expect(requests).toEqual(["reactions.get"]);
    },
  );

  it("checks the exact message on cold start and fails closed on deleted or mismatched rows", async () => {
    using cached = vi
      .spyOn(slack, "readSlackDirectory")
      .mockReturnValue({ ...directory, verified: false });
    const serve = (result: unknown) =>
      fixture((path) => (path === "auth.test" ? Response.json(identity) : Response.json(result)));
    for (const result of [
      { ...selected, channel: "C456" },
      { ...selected, message: { ...selected.message, ts: root } },
      { ...selected, message: { ...selected.message, channel: "C456" } },
      { ...selected, message: { ...selected.message, hidden: true } },
      { ...selected, message: { ...selected.message, subtype: "tombstone" } },
      { ...selected, message: { ...selected.message, deleted_ts: reply } },
    ]) {
      serve(result);
      expect(await resolve(permalink)).toEqual([]);
    }
    cached.mockReturnValue(null);
    slack.clearSlackWorkspace();
    const requests = serve(selected);
    expect(await resolve(permalink)).toMatchObject([
      { id: `slack:C123:${reply}` },
      { id: `slack:C123:${root}` },
    ]);
    expect(requests).toEqual(["auth.test", "reactions.get"]);
    cached.mockReturnValue({
      ...directory,
      identity: { ...identity, url: "https://other.slack.com/" },
    });
    expect(await resolve(permalink)).toEqual([]);
    expect(requests).toHaveLength(2);
  });

  it("distinguishes an inaccessible message from a retryable failure", async () => {
    using _cached = vi.spyOn(slack, "readSlackDirectory").mockReturnValue(directory);
    fixture(() =>
      Response.json({ error: "Slack request failed: message_not_found" }, { status: 400 }),
    );
    expect(await resolve(permalink)).toEqual([]);
    fixture(() => Response.json({ error: "Slack request failed: ratelimited" }, { status: 400 }));
    await expect(resolve(permalink)).rejects.toThrow("ratelimited");
  });

  it("stops a disconnected account from probing each link and rechecks after reconnect", async () => {
    const calls = fixture(() =>
      Response.json({ code: "not_connected", error: "Connect Slack" }, { status: 409 }),
    );
    const retry = vi.fn();
    const keys = ["C1", "D1", "G1", "C2"].map((id) => `slack:${id}:${reply}`);
    expect(await publishedItems([], keys, new AbortController().signal, retry)).toEqual([]);
    expect(calls).toEqual(["auth.test"]);
    expect(retry).not.toHaveBeenCalled();
    slack.clearSlackWorkspace();
    fixture((path) => Response.json(path === "auth.test" ? identity : selected));
    expect(await resolve(permalink)).toHaveLength(2);
  });

  it("discards a delayed message check if Slack reconnects", async () => {
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<Response>();
    fixture((path) => {
      if (path === "auth.test") return Response.json(identity);
      started.resolve();
      return pending.promise;
    });
    const lookup = resolve(permalink);
    await started.promise;
    slack.clearSlackWorkspace();
    pending.resolve(Response.json(selected));
    await expect(lookup).rejects.toMatchObject({ name: "AbortError" });
  });
});
