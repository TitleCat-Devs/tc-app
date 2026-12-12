import { TITLECAT_ADMIN_HOSTNAME, TITLECAT_SLACK_WORKSPACE_URL } from "@t3tools/shared/forkBrand";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "../../lib/storage";
import type { SlackConversation } from "../slack/slackApi";
import * as slack from "../slack/slackStore";
import { publishedItems } from "./publishedItems";
import { resolveWorkspaceReference, workspaceReference } from "./workspaceReference";

const uuid = "12345678-9abc-4def-9123-456789abcdef";
const other = "abcdef01-2345-4678-9012-3456789abcde";
const crm = `https://${TITLECAT_ADMIN_HOSTNAME}/internal/crm`;
const permalink = `${TITLECAT_SLACK_WORKSPACE_URL}archives/C123/p1712345680000200`;
const root = "1712345678.000100";
const reply = "1712345680.000200";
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

function fixture(response: (path: string) => Response | Promise<Response>) {
  const storage = createMemoryStorage();
  storage.setItem(
    "panther:titlecat-auth",
    JSON.stringify({ sessionId: "test", accessToken: "fixture" }),
  );
  vi.stubGlobal("localStorage", storage);
  const requests: string[] = [];
  vi.stubGlobal("fetch", (_url: URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { path: string };
    requests.push(body.path);
    return response(body.path);
  });
  return requests;
}

afterEach(() => vi.unstubAllGlobals());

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
      permalink.replace("C123", "D123"),
      `${permalink}?cid=C456`,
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
    ]) {
      expect(await resolveWorkspaceReference(key, new AbortController().signal)).toEqual([]);
    }
    expect(requests).toEqual([]);
  });

  it("combines exact employee mentions and a read receipt without probing quotes, duplicates, pasted lists or ambiguous links", async () => {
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
    expect(await publishedItems(examples, undefined, signal)).toEqual([]);
    expect(await publishedItems(["TIT-1 TIT-2 TIT-3 TIT-4"], undefined, signal)).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(await publishedItems([note, ...examples], readKey, signal)).toEqual([
      { id: readKey, kind: "crm-company", title: "CRM company" },
    ]);
    expect(calls).toEqual(["/companies/" + uuid]);
    expect(await publishedItems([], readKey, signal)).toHaveLength(1);
    expect(await publishedItems([], readKey, AbortSignal.abort())).toEqual([]);
    expect(calls).toHaveLength(2);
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

  it("links only the public Slack message addressed by the permalink, ignoring unverified parent IDs", async () => {
    using cached = vi.spyOn(slack, "readSlackDirectory").mockReturnValue(directory);
    const requests = fixture(() => Response.json({}));
    const message = (ts: string) => ({
      id: `slack:C123:${ts}`,
      kind: "slack-message",
      title: "Slack message",
      staffWide: true,
    });
    expect(await resolve(`${permalink}?thread_ts=${root}&cid=C123&token=secret`)).toEqual([
      message(reply),
    ]);
    for (const invalid of ["secret", reply, "1712345680.000201", `${root}&thread_ts=${reply}`]) {
      expect(await resolve(`${permalink}?thread_ts=${invalid}`)).toEqual([message(reply)]);
    }
    cached.mockReturnValue({
      ...directory,
      conversationsById: new Map([[channel.id, { ...channel, is_private: true }]]),
    });
    expect(await resolve(permalink)).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("checks only the current workspace and channel on a cold start and fails closed on unknown visibility", async () => {
    using cached = vi
      .spyOn(slack, "readSlackDirectory")
      .mockReturnValue({ ...directory, verified: false });
    const serve = (info: SlackConversation) =>
      fixture((path) =>
        path === "auth.test" ? Response.json(identity) : Response.json({ channel: info }),
      );
    for (const info of [
      { id: "C123" },
      { ...channel, is_private: true },
      { ...channel, is_im: true },
      { ...channel, id: "C456" },
    ]) {
      serve(info);
      expect(await resolve(permalink)).toEqual([]);
    }
    cached.mockReturnValue(null);
    const requests = serve(channel);
    expect(await resolve(permalink)).toMatchObject([{ id: `slack:C123:${reply}` }]);
    expect(requests).toEqual(["auth.test", "conversations.info"]);
    cached.mockReturnValue({
      ...directory,
      identity: { ...identity, url: "https://other.slack.com/" },
    });
    expect(await resolve(permalink)).toEqual([]);
  });

  it("discards a delayed channel check if Slack reconnects", async () => {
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
    pending.resolve(Response.json({ channel }));
    await expect(lookup).rejects.toMatchObject({ name: "AbortError" });
  });
});
