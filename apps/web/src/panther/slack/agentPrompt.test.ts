import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "../../lib/storage";
import type { SlackConversation } from "./slackApi";

const root = { user: "U1", ts: "1712345678.000100", text: "Original question" };
const reply = { user: "U2", ts: "1712345680.000200", thread_ts: root.ts, text: "Reply to <@U1>" };
const latest = { user: "U1", ts: "1712345685.000300", thread_ts: root.ts, text: "Closing remark" };

interface Request {
  readonly path: string;
  readonly query: Record<string, string>;
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", createMemoryStorage());
  localStorage.setItem(
    "panther:titlecat-auth",
    JSON.stringify({ sessionId: "test", accessToken: "fixture" }),
  );
});

afterEach(() => vi.unstubAllGlobals());

async function fixture(
  page: (cursor?: string) => Response | Promise<Response>,
  channel: SlackConversation = { id: "C1", name: "orders" },
) {
  const calls: Request[] = [];
  vi.stubGlobal("fetch", (_url: URL, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as Request;
    calls.push(request);
    switch (request.path) {
      case "auth.test":
        return Response.json({
          user_id: "U1",
          user: "ana",
          team_id: "T1",
          team: "Work",
          url: "https://work.slack.com/",
        });
      case "users.list":
        return Response.json({
          members: [
            { id: "U1", name: "Ana" },
            { id: "U2", name: "Lee" },
          ],
        });
      case "users.conversations":
        return Response.json({ channels: [channel] });
      case "conversations.replies":
        return page(request.query.cursor);
      case "chat.getPermalink":
        return Response.json({ permalink: "https://work.slack.com/archives/C1/test" });
      default:
        throw new Error(`Unexpected request ${request.path}`);
    }
  });
  const { resolveSlackMessagePayload } = await import("./agentPrompt");
  const { slackAccountSignal } = await import("./slackStore");
  return {
    add(ts = reply.ts, threadTs: string | null = root.ts, teamId: string | null = "T1") {
      return resolveSlackMessagePayload({
        channel: channel.id,
        ts,
        threadTs,
        teamId,
        signal: slackAccountSignal(),
      });
    },
    conversations: () => calls.filter(({ path }) => path.startsWith("conversations.")),
  };
}

describe("Slack to draft", () => {
  it("uses each page once, keeps the selected reply, and preserves both ends of a long private thread", async () => {
    const last = { ...latest, text: "X".repeat(75_000) + latest.text };
    const slack = await fixture((cursor) =>
      Response.json(
        cursor
          ? { messages: [root, last] }
          : {
              messages: [{ ...root, reply_count: 2 }, reply],
              has_more: true,
              response_metadata: { next_cursor: "second" },
            },
      ),
    );
    const { object, ref, replyCount } = await slack.add();
    expect(slack.conversations()).toEqual([
      {
        method: "GET",
        service: "slack",
        path: "conversations.replies",
        query: { channel: "C1", ts: root.ts, limit: 200 },
      },
      {
        method: "GET",
        service: "slack",
        path: "conversations.replies",
        query: { channel: "C1", ts: root.ts, limit: 200, cursor: "second" },
      },
    ]);
    expect(replyCount).toBe(2);
    expect(ref?.id).toBe(`slack:C1:${reply.ts}`);
    expect(object).toMatchObject({
      complete: true,
      source: "Reply 1 of 2 in #orders",
      author: "Lee",
    });
    expect(object.body).toContain("Original message · Ana");
    expect(object.body).toContain("Reply 1 (selected) · Lee");
    expect(object.body).toContain("Reply to @Ana");
    expect(object.body.indexOf("Original question")).toBeLessThan(
      object.body.indexOf("Reply to @Ana"),
    );
    expect(object.body.endsWith(latest.text)).toBe(true);
    const { workObjectRecord } = await import("../objects/workObject");
    expect(workObjectRecord(object)).toMatchObject({
      payload: { body: object.body, archive: "[private]" },
    });
  });

  it("links a public reply and its root while keeping the complete context out of the archive", async () => {
    const slack = await fixture(() => Response.json({ messages: [root, reply] }), {
      id: "C1",
      is_channel: true,
      is_private: false,
    });
    const { object, links } = await slack.add();
    expect(object).toMatchObject({ staffWide: true, id: `slack:C1:${reply.ts}` });
    expect(links).toMatchObject([
      { id: `slack:C1:${reply.ts}`, staffWide: true },
      { id: `slack:C1:${root.ts}`, staffWide: true },
    ]);
    const { workObjectRecord } = await import("../objects/workObject");
    expect(workObjectRecord(object)).toMatchObject({ payload: { archive: "[private]" } });
    expect((await slack.add(root.ts, null)).links).toHaveLength(1);
    expect((await slack.add(reply.ts, root.ts, null)).object.staffWide).not.toBe(true);
  });

  it.each([
    { id: "C1" },
    { id: "C1", is_private: true },
    { id: "D1", is_private: false },
    { id: "G1", is_private: false },
    { id: "C1", is_private: false, is_im: true },
    { id: "C1", is_private: false, is_mpim: true },
    { id: "C1", is_private: false, is_group: true },
    { id: "C1", is_private: false, is_channel: false },
  ])(
    "links both messages without exposing a non-public Slack conversation (%j)",
    async (channel) => {
      const slack = await fixture(() => Response.json({ messages: [root, reply] }), channel);
      const { object, links } = await slack.add();
      expect(object.staffWide).not.toBe(true);
      expect(links).toEqual(
        [reply, root].map(({ ts }) => ({
          id: `slack:${channel.id}:${ts}`,
          ...(ts === reply.ts ? { slackRootId: `slack:${channel.id}:${root.ts}` } : {}),
          kind: "slack-message",
          title: "Slack message",
        })),
      );
    },
  );

  it("adds an unthreaded message without requesting channel history", async () => {
    const slack = await fixture(() => Response.json({ messages: [root] }));
    const { object, replyCount } = await slack.add(root.ts, null);
    expect(object).toMatchObject({ source: "#orders", body: root.text });
    expect(replyCount).toBe(0);
    expect(slack.conversations()).toHaveLength(1);
  });

  it.each([{ messages: [root, latest] }, { messages: [root, { ...reply, subtype: "tombstone" }] }])(
    "never uses the parent or a nearby message for a missing selection",
    async (page) => {
      const slack = await fixture(() => Response.json(page));
      await expect(slack.add()).rejects.toThrow("no longer available");
      expect(slack.conversations()).toHaveLength(1);
    },
  );

  it.each([
    { messages: [root, reply], has_more: true },
    { messages: [{ ...root, reply_count: 3 }, reply] },
    { messages: [root, { ...reply, thread_ts: undefined }] },
    { messages: [root, { ...reply, thread_ts: latest.ts }] },
  ])("rejects an incomplete conversation instead of attaching an excerpt", async (page) => {
    const slack = await fixture(() => Response.json(page));
    await expect(slack.add()).rejects.toThrow("whole thread");
    expect(slack.conversations()).toHaveLength(1);
  });

  it("reports a provider failure without falling back to channel history", async () => {
    const slack = await fixture(() =>
      Response.json({ error: "Slack request failed: thread_not_found" }, { status: 400 }),
    );
    const { slackAttachmentError } = await import("./agentPrompt");
    const error = await slack.add().catch(slackAttachmentError);
    expect(error).toContain("no longer available");
    expect(slack.conversations()).toHaveLength(1);
  });

  it("rejects a stuck cursor instead of silently attaching an excerpt", async () => {
    const slack = await fixture(() =>
      Response.json({ messages: [root, reply], response_metadata: { next_cursor: "stuck" } }),
    );
    await expect(slack.add()).rejects.toThrow("whole thread");
    expect(slack.conversations()).toHaveLength(2);
  });

  it("does not cap long conversations at the directory's ten-page limit", async () => {
    const slack = await fixture((cursor) => {
      const index = Number(cursor ?? 0);
      return Response.json({
        messages:
          index === 0
            ? [{ ...root, reply_count: 11 }]
            : [
                {
                  ...reply,
                  ts: `1712345680.${String(index).padStart(6, "0")}`,
                  text: `Answer ${index}`,
                },
              ],
        response_metadata: { next_cursor: index === 11 ? "" : String(index + 1) },
      });
    });
    const { object, replyCount } = await slack.add(root.ts, null);
    expect(replyCount).toBe(11);
    expect(object.body.endsWith("Answer 11")).toBe(true);
    expect(slack.conversations()).toHaveLength(12);
  });

  it("rejects the wrong workspace before requesting any message", async () => {
    const slack = await fixture(() => Response.json({ messages: [root] }));
    await expect(slack.add(root.ts, null, "T2")).rejects.toThrow("Open Work in Slack");
    expect(slack.conversations()).toHaveLength(0);
  });

  it("does not continue paging with another Slack account", async () => {
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<Response>();
    const slack = await fixture(() => {
      started.resolve();
      return gate.promise;
    });
    const request = slack.add();
    await started.promise;
    const { clearSlackWorkspace } = await import("./slackStore");
    clearSlackWorkspace();
    gate.resolve(
      Response.json({ messages: [root, reply], response_metadata: { next_cursor: "another" } }),
    );
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(slack.conversations()).toHaveLength(1);
  });
});
