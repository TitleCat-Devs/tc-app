import { describe, expect, it } from "vite-plus/test";

import { mentionsUser, mrkdwnToPlainText, parseMrkdwn } from "./mrkdwn";

const names = {
  user: (id: string) => ({ U1: "Dana" })[id],
  channel: (id: string) => ({ C1: "ops" })[id],
};

describe("parseMrkdwn", () => {
  it("parses formatting, links, mentions and emoji into nodes", () => {
    expect(
      parseMrkdwn(
        "*Ship* _it_ ~now~ `x<y` <@U1> in <#C1|ops>, see <https://a.co/b?c=1&amp;d=2|docs> :tada: :nope:",
      ),
    ).toEqual([
      { type: "bold", children: [{ type: "text", text: "Ship" }] },
      { type: "text", text: " " },
      { type: "italic", children: [{ type: "text", text: "it" }] },
      { type: "text", text: " " },
      { type: "strike", children: [{ type: "text", text: "now" }] },
      { type: "text", text: " " },
      { type: "code", text: "x<y" },
      { type: "text", text: " " },
      { type: "user", id: "U1", label: null },
      { type: "text", text: " in " },
      { type: "channel", id: "C1", label: "ops" },
      { type: "text", text: ", see " },
      { type: "link", url: "https://a.co/b?c=1&d=2", label: "docs" },
      { type: "text", text: " " },
      { type: "emoji", name: "tada", glyph: null },
      { type: "text", text: " " },
      { type: "emoji", name: "nope", glyph: null },
    ]);
  });

  it("leaves markers inside words, code and unclosed runs as text", () => {
    expect(parseMrkdwn("snake_case_name and 2*3*4 and *open")).toEqual([
      { type: "text", text: "snake_case_name and 2*3*4 and *open" },
    ]);
    expect(parseMrkdwn("`*not bold*`")).toEqual([{ type: "code", text: "*not bold*" }]);
  });

  it("keeps escaped HTML as text and never links unsafe schemes", () => {
    expect(
      parseMrkdwn("&lt;script&gt;alert(1)&lt;/script&gt; <javascript:alert(1)|click>"),
    ).toEqual([{ type: "text", text: "<script>alert(1)</script> click" }]);
  });

  it("splits code fences and quotes into blocks", () => {
    expect(
      parseMrkdwn("Before\n```\nconst a = 1 &lt; 2;\n```\n&gt; quoted *line*\n&gt; two\nAfter"),
    ).toEqual([
      { type: "text", text: "Before" },
      { type: "pre", text: "const a = 1 < 2;" },
      {
        type: "quote",
        children: [
          { type: "text", text: "quoted " },
          { type: "bold", children: [{ type: "text", text: "line" }] },
          { type: "text", text: "\ntwo" },
        ],
      },
      { type: "text", text: "After" },
    ]);
  });

  it("reads broadcasts, user groups and dates", () => {
    expect(parseMrkdwn("<!here> <!subteam^S1|@eng> <!date^1700000000^{date}|Nov 14>")).toEqual([
      { type: "broadcast", name: "here" },
      { type: "text", text: " " },
      { type: "usergroup", id: "S1", label: "@eng" },
      { type: "text", text: " Nov 14" },
    ]);
  });
});

describe("mrkdwnToPlainText", () => {
  it("resolves names and drops formatting", () => {
    expect(
      mrkdwnToPlainText(
        parseMrkdwn("*Hi* <@U1>, check <#C1> and <https://x.io|this> :+1::skin-tone-3:"),
        names,
      ),
    ).toBe("Hi @Dana, check #ops and this (https://x.io) :+1::skin-tone-3:");
  });
});

describe("mentionsUser", () => {
  it("finds direct, nested and broadcast mentions", () => {
    expect(mentionsUser(parseMrkdwn("hey <@U1>"), "U1")).toBe(true);
    expect(mentionsUser(parseMrkdwn("&gt; *ping <@U1>*"), "U1")).toBe(true);
    expect(mentionsUser(parseMrkdwn("<!channel> standup"), "U1")).toBe(true);
    expect(mentionsUser(parseMrkdwn("hey <@U2> `<@U1>`"), "U1")).toBe(false);
  });
});
