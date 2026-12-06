import { describe, expect, it } from "vite-plus/test";

import type { SlackConversation, SlackMessage, SlackUser } from "./slackApi";
import {
  applyNewestPage,
  autocompleteAt,
  buildStreamRows,
  compareTs,
  conversationName,
  decodeForEditing,
  encodeOutgoing,
  isUnread,
  messageAuthor,
  seedReadMarks,
  sidebarGroups,
  tsBefore,
  tsFromParam,
  tsToParam,
  unresolvedUserIds,
} from "./slackLogic";
import { parseSlackSearch, slackRouteState, slackSearchFor } from "./slackRoute";

// Local-time timestamps, so day boundaries hold in any test time zone.
const at = (day: number, hour: number, minute: number) =>
  `${new Date(2026, 11, day, hour, minute).getTime() / 1000}.000100`;
const message = (ts: string, user: string, extra: Partial<SlackMessage> = {}): SlackMessage => ({
  ts,
  user,
  text: "hi",
  ...extra,
});

describe("compareTs", () => {
  it("orders by seconds then micros without float rounding", () => {
    expect(compareTs("1712345678.123450", "1712345678.12345")).toBe(0);
    expect(compareTs("1712345678.000009", "1712345678.000010")).toBeLessThan(0);
    expect(compareTs("999999999.999999", "1000000000.000000")).toBeLessThan(0);
    expect(tsBefore("1712345678.000000")).toBe("1712345677.999999");
    expect(tsBefore("1712345678.000100")).toBe("1712345678.000099");
  });
});

describe("buildStreamRows", () => {
  const now = new Date(2026, 11, 6, 12, 0);

  it("adds day dividers and groups an author's messages within five minutes", () => {
    const rows = buildStreamRows(
      [
        message(at(5, 9, 0), "A"),
        message(at(6, 9, 0), "A"),
        message(at(6, 9, 4), "A"),
        message(at(6, 9, 10), "A"),
        message(at(6, 9, 11), "B"),
        message(at(6, 9, 12), "B", { subtype: "channel_join" }),
      ],
      { lastReadTs: null, myUserId: "ME", now },
    );
    expect(
      rows.map((row) =>
        row.kind === "message"
          ? `${row.message.user}:${row.grouped}`
          : row.kind === "day"
            ? row.label
            : row.kind,
      ),
    ).toEqual([
      "Yesterday",
      "A:false",
      "Today",
      "A:false",
      "A:true",
      "A:false",
      "B:false",
      "B:false",
    ]);
  });

  it("puts the unread divider before the first newer message from someone else", () => {
    const rows = buildStreamRows(
      [message(at(6, 9, 0), "A"), message(at(6, 9, 1), "ME"), message(at(6, 9, 2), "A")],
      { lastReadTs: at(6, 9, 0), myUserId: "ME", now },
    );
    expect(rows.map((row) => row.kind)).toEqual(["day", "message", "message", "unread", "message"]);
    expect(rows.at(-1)).toMatchObject({ kind: "message", grouped: false });
  });
});

describe("unread marks", () => {
  it("counts a conversation unread only after a stored mark", () => {
    expect(isUnread("1700000002.000000", "1700000001.000000")).toBe(true);
    expect(isUnread("1700000001.000000", "1700000001.000000")).toBe(false);
    expect(isUnread("1700000002.000000", undefined)).toBe(false);
  });

  it("seeds marks only for conversations without one", () => {
    expect(
      seedReadMarks(
        new Map([
          ["T:C1", "2.0"],
          ["T:C2", "5.0"],
        ]),
        { "T:C1": "1.0" },
      ),
    ).toEqual({ "T:C2": "5.0" });
  });
});

describe("applyNewestPage", () => {
  it("replaces the refetched range so edits and deletions show, keeping older history", () => {
    const current = [
      message("1.000000", "A"),
      message("2.000000", "A"),
      message("3.000000", "A", { text: "old" }),
    ];
    const page = [message("3.000000", "A", { text: "edited" }), message("4.000000", "B")];
    expect(applyNewestPage(current, page, true).map((item) => [item.ts, item.text])).toEqual([
      ["1.000000", "hi"],
      ["2.000000", "hi"],
      ["3.000000", "edited"],
      ["4.000000", "hi"],
    ]);
    expect(
      applyNewestPage(current, [message("3.000000", "A")], false).map((item) => item.ts),
    ).toEqual(["3.000000"]);
  });
});

describe("composer", () => {
  it("finds the mention, channel or emoji being typed", () => {
    expect(autocompleteAt("hi @da", 6)).toEqual({ trigger: "@", query: "da", start: 3 });
    expect(autocompleteAt("see #op", 7)).toEqual({ trigger: "#", query: "op", start: 4 });
    expect(autocompleteAt("nice :ta", 8)).toEqual({ trigger: ":", query: "ta", start: 5 });
    expect(autocompleteAt("mail a@b", 8)).toBeNull();
    expect(autocompleteAt("time 10:3", 9)).toBeNull();
  });

  it("escapes text and turns picked labels into Slack references", () => {
    const tokens = [
      { label: "@Dana Ruiz", token: "<@U1>" },
      { label: "@Dana", token: "<@U2>" },
      { label: "#ops", token: "<#C1>" },
    ];
    expect(encodeOutgoing("@Dana Ruiz & @Dana: 1 < 2 in #ops, not #opsx", tokens)).toBe(
      "<@U1> &amp; <@U2>: 1 &lt; 2 in <#C1>, not #opsx",
    );
  });

  it("round-trips a sent message back into editable text", () => {
    const decoded = decodeForEditing("<@U1> &amp; <#C1> &lt;3", {
      user: (id) => (id === "U1" ? "Dana" : undefined),
      channel: (id) => (id === "C1" ? "ops" : undefined),
    });
    expect(decoded.text).toBe("@Dana & #ops <3");
    expect(encodeOutgoing(decoded.text, decoded.tokens)).toBe("<@U1> &amp; <#C1> &lt;3");
  });
});

describe("names", () => {
  const users = new Map<string, SlackUser>([
    ["U1", { id: "U1", name: "ana", profile: { display_name: "Ana" } }],
  ]);
  const im = (user: string): SlackConversation => ({ id: `D-${user}`, is_im: true, user });

  it("never shows a raw user ID for a DM or an author", () => {
    expect(conversationName(im("USLACKBOT"), users, "U1")).toBe("Slackbot");
    expect(conversationName(im("U404"), users, "U1")).toBe("Unknown user");
    expect(conversationName(im("U1"), users, "U1")).toBe("Ana (you)");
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
});

describe("sidebarGroups", () => {
  const channel = (id: string, name: string): SlackConversation => ({ id, name, is_channel: true });
  const dm = (id: string): SlackConversation => ({ id, is_im: true, user: `U${id}` });
  const conversations = [
    channel("C2", "sales"),
    channel("C1", "general"),
    dm("D1"),
    dm("D2"),
    dm("D3"),
    dm("D4"),
  ];
  const latest = new Map([
    ["D1", "100.000000"],
    ["D2", "300.000000"],
    ["D3", "200.000000"],
  ]);
  const base = {
    conversations,
    name: (conversation: SlackConversation) => conversation.name ?? conversation.id,
    latest,
    unread: new Set<string>(),
    currentId: null,
    collapsed: { channels: false, dms: false },
    showAllDms: false,
    dmLimit: 2,
  };
  const ids = (items: ReadonlyArray<SlackConversation>) => items.map((item) => item.id);

  it("sorts channels by name and DMs by newest message, limiting DMs until Show all", () => {
    const groups = sidebarGroups(base);
    expect(ids(groups.channels)).toEqual(["C1", "C2"]);
    expect(ids(groups.dms)).toEqual(["D2", "D3"]);
    expect(groups).toMatchObject({ totalDms: 4, hiddenDms: 2 });
    expect(ids(sidebarGroups({ ...base, showAllDms: true }).dms)).toEqual(["D2", "D3", "D1", "D4"]);
  });

  it("keeps unread and current rows past the limit and in collapsed groups", () => {
    const input = { ...base, unread: new Set(["D4", "C2"]), currentId: "D1" };
    expect(ids(sidebarGroups(input).dms)).toEqual(["D2", "D3", "D1", "D4"]);
    const collapsed = sidebarGroups({ ...input, collapsed: { channels: true, dms: true } });
    expect(ids(collapsed.channels)).toEqual(["C2"]);
    expect(ids(collapsed.dms)).toEqual(["D1", "D4"]);
    expect(collapsed.hiddenDms).toBe(0);
  });
});

describe("slack route", () => {
  it("writes timestamps like Slack permalinks and reads either form", () => {
    expect(tsToParam("1712345678.000100")).toBe("p1712345678000100");
    expect(tsFromParam("p1712345678000100")).toBe("1712345678.000100");
    expect(tsFromParam("1712345678.000100")).toBe("1712345678.000100");
    // The router JSON-parses a bare decimal into a lossy number; only strings are trusted.
    expect(tsFromParam(1712345678.0001)).toBeNull();
    expect(tsFromParam("p12")).toBeNull();
  });

  it("round-trips a conversation with an open thread through search params", () => {
    const view = { kind: "conversation", channel: "C1", focusTs: "1712345678.000100" } as const;
    const thread = { channel: "C1", threadTs: "1712345600.000200", focusTs: null };
    const search = slackSearchFor(view, thread);
    expect(search).toEqual({ c: "C1", at: "p1712345678000100", thread: "p1712345600000200" });
    expect(slackRouteState(parseSlackSearch({ ...search }))).toEqual({ view, thread });
  });

  it("drops a thread that belongs to another conversation and ignores junk", () => {
    expect(
      slackSearchFor({ kind: "mentions" }, { channel: "C1", threadTs: "1.000000", focusTs: null }),
    ).toEqual({ view: "mentions" });
    expect(slackRouteState(parseSlackSearch({ c: "bad id", thread: "p1", view: "nope" }))).toEqual({
      view: null,
      thread: null,
    });
    expect(slackRouteState(parseSlackSearch({ q: 42 })).view).toEqual({
      kind: "search",
      query: "42",
    });
  });
});
