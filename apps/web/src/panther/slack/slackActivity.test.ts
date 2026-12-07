import { describe, expect, it } from "vite-plus/test";

import { buildActivity, filterActivity, mentionVia, type ActivitySources } from "./slackActivity";
import type { SlackConversation, SlackMessage } from "./slackApi";

const ME = "UME";
const conversations = new Map<string, SlackConversation>([
  ["C1", { id: "C1", name: "prod-alerts" }],
  ["D1", { id: "D1", is_im: true, user: "U2" }],
]);
const message = (ts: string, user: string, text: string, extra: Partial<SlackMessage> = {}) =>
  ({ ts, user, text, ...extra }) satisfies SlackMessage;

const sources = (overrides: Partial<ActivitySources>): ActivitySources => ({
  me: ME,
  myGroups: new Set(["S1"]),
  conversations,
  hidden: new Set(),
  mentions: [],
  messages: [],
  threads: [],
  readTs: (channel) => (channel === "C1" ? "100.000000" : "300.000000"),
  ...overrides,
});

describe("Slack activity", () => {
  it("finds @channel and group mentions in blocks, not just your own name", () => {
    const alert = message("1.0", "UBOT", "ALERT", {
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "<!channel> CPU is in ALARM" } }],
    });
    expect(mentionVia(alert, ME, new Set())).toBe("@channel");
    expect(mentionVia(message("1.0", "U2", "hi <!subteam^S1>"), ME, new Set(["S1"]))).toBe("S1");
    expect(mentionVia(message("1.0", "U2", "hi <!subteam^S9>"), ME, new Set(["S1"]))).toBe(
      undefined,
    );
    expect(mentionVia(message("1.0", "U2", `<@${ME}> look`), ME, new Set())).toBeNull();
  });

  it("merges mentions, DMs and thread replies, newest first, without duplicates", () => {
    const items = buildActivity(
      sources({
        messages: [
          { channel: "C1", message: message("200.0", "UBOT", "<!here> deploy done") },
          { channel: "C1", message: message("210.0", "U2", "no mention") },
          { channel: "C1", message: message("220.0", ME, "<!channel> mine") },
          { channel: "D1", message: message("250.0", "U2", "older dm") },
          { channel: "D1", message: message("400.0", "U2", "newest dm") },
        ],
        mentions: [
          {
            ts: "200.0",
            user: "UBOT",
            text: "<!here> deploy done",
            channel: { id: "C1", name: "prod-alerts" },
          },
          {
            ts: "50.0",
            user: "U2",
            text: `<@${ME}> in a thread`,
            permalink: "https://x.slack.com/archives/C1/p50?thread_ts=40.0",
            channel: { id: "C1", name: "prod-alerts" },
          },
        ],
        threads: [
          {
            channel: "C1",
            threadTs: "10.0",
            readTs: "500.0",
            messages: [
              message("10.0", "U2", "parent"),
              message("20.0", "U3", "before you joined"),
              message("30.0", ME, "my reply"),
              message("510.0", "U3", "after you"),
              message("520.0", "U2", "and again"),
            ],
          },
        ],
      }),
    );
    expect(items.map((item) => [item.kind, item.message.ts, item.unread])).toEqual([
      ["thread", "520.0", true],
      ["dm", "400.0", true],
      ["mention", "200.0", true],
      ["mention", "50.0", false],
    ]);
    expect(items[0]!.newReplies).toBe(2);
    expect(items[2]!.via).toBe("@here");
    expect(items[3]!.threadTs).toBe("40.0");
    expect(filterActivity(items, "mentions", true).map((item) => item.message.ts)).toEqual([
      "200.0",
    ]);
  });
});
