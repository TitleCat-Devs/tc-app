import { describe, expect, it } from "vite-plus/test";

import type { SlackConversation, SlackUser } from "./slackApi";
import {
  conversationName,
  messageAuthor,
  messageBodies,
  tsFromParam,
  tsToParam,
  unresolvedUserIds,
} from "./slackLogic";
import {
  parseSlackSearch,
  slackPermalinkPath,
  slackSearchMessageTs,
  slackWebUrl,
} from "./slackRoute";

describe("names", () => {
  const users = new Map<string, SlackUser>([
    ["U1", { id: "U1", name: "ana", profile: { display_name: "Ana" } }],
  ]);
  const im = (user: string): SlackConversation => ({ id: `D-${user}`, is_im: true, user });

  it("never shows a raw user ID for a DM or an author", () => {
    expect(conversationName(im("USLACKBOT"), users, "U1")).toBe("Slackbot");
    expect(conversationName(im("U404"), users, "U1")).toBe("Unknown user");
    expect(conversationName(im("U1"), users, "U1")).toBe("Ana (you)");
    const group = { id: "G1", is_mpim: true, name: "mpdm-sam--ana--maggie-1" };
    expect(conversationName(group, users, "U1")).toBe("maggie, sam");
    expect(messageAuthor({ ts: "1.0", user: "USLACKBOT" }, users)).toMatchObject({
      name: "Slackbot",
      isBot: true,
    });
    expect(
      messageAuthor(
        { ts: "1.0", bot_id: "B1" },
        users,
        new Map([["B1", { id: "B1", name: "Deploys", icons: { image_48: "deploys.png" } }]]),
      ),
    ).toEqual({ name: "Deploys", image: "deploys.png", isBot: true });
    expect(messageAuthor({ ts: "1.0", bot_id: "B2" }, users).name).toBe("App");
  });

  it("asks users.info only for unknown person IDs", () => {
    expect(unresolvedUserIds(["U1", "U2", "U2", "USLACKBOT", undefined, "B1"], users)).toEqual([
      "U2",
    ]);
  });

  it("extracts text from Block Kit sections and headers", () => {
    expect(
      messageBodies({
        ts: "1.0",
        text: "fallback",
        blocks: [
          { type: "header", text: { type: "plain_text", text: "Alert" } },
          { type: "section", text: { type: "mrkdwn", text: "CPU high" } },
        ],
      }),
    ).toEqual(["Alert", "CPU high"]);
  });
});

describe("slack route", () => {
  it("keeps the conversation, reply and parent from a workspace permalink", () => {
    const permalink = new URL(
      "https://titlecat.slack.com/archives/C123/p1712345678000100?thread_ts=1712345677.000000&cid=C123",
    );
    expect(slackPermalinkPath(permalink)).toBe(
      "/slack?c=C123&at=p1712345678000100&parent=p1712345677000000",
    );
    permalink.searchParams.set("cid", "C999");
    expect(slackPermalinkPath(permalink)).toBe("/slack?c=C123&at=p1712345678000100");
  });
  it("writes timestamps like Slack permalinks and reads either form", () => {
    expect(tsToParam("1712345678.000100")).toBe("p1712345678000100");
    expect(tsFromParam("p1712345678000100")).toBe("1712345678.000100");
    expect(tsFromParam("1712345678.000100")).toBe("1712345678.000100");
    expect(tsFromParam(1712345678.0001)).toBeNull();
    expect(tsFromParam("p12")).toBeNull();
  });

  it("parses channel and message deep-link search params and builds Slack web URLs", () => {
    const parsed = parseSlackSearch({ c: "C123", at: "p1712345678000100" });
    expect(parsed).toEqual({ c: "C123", at: "p1712345678000100", msg: undefined });
    expect(slackSearchMessageTs(parsed)).toBe("1712345678.000100");
    expect(slackWebUrl("T123", "C123", slackSearchMessageTs(parsed))).toBe(
      "https://app.slack.com/client/T123/C123/1712345678.000100",
    );
    expect(slackWebUrl("T123", "C123")).toBe("https://app.slack.com/client/T123/C123");
    expect(slackWebUrl(null)).toBe("https://titlecat.slack.com/");
    expect(slackWebUrl(null, "C123")).toBe("https://titlecat.slack.com/archives/C123");
    expect(slackWebUrl(null, "C123", slackSearchMessageTs(parsed))).toBe(
      "https://titlecat.slack.com/archives/C123/p1712345678000100",
    );
    expect(parseSlackSearch({ c: "bad id", msg: "p1712345678000100" })).toEqual({
      c: undefined,
      at: undefined,
      msg: undefined,
    });
  });
});
