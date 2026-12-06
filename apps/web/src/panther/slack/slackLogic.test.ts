import { describe, expect, it } from "vite-plus/test";

import type { SlackMessage } from "./slackApi";
import {
  applyNewestPage,
  autocompleteAt,
  buildStreamRows,
  compareTs,
  decodeForEditing,
  encodeOutgoing,
  isUnread,
  seedReadMarks,
  tsBefore,
} from "./slackLogic";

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
