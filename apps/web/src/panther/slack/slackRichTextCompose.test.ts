import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";

import {
  docToDraft,
  docToOutgoing,
  docToRichText,
  draftToDoc,
  mentionToken,
  mrkdwnToDoc,
  richTextToDoc,
  type MentionResolver,
} from "./slackRichTextCompose";

const text = (value: string, ...marks: string[]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks.length > 0 ? { marks: marks.map((type) => ({ type })) } : {}),
});
const p = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const mention = (kind: string, id: string, label: string): JSONContent => ({
  type: "slackMention",
  attrs: { kind, id, label },
});
const doc = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });

const names: MentionResolver = {
  user: (id) => ({ U1: "Dana" })[id],
  channel: (id) => ({ C1: "ops" })[id],
  usergroup: (id) => ({ S1: "oncall" })[id],
  emoji: (name) => ({ glyph: name === "tada" ? "🎉" : null, url: null }),
};

describe("mentionToken", () => {
  it("encodes each mention kind as Slack's reference syntax", () => {
    expect(mentionToken({ kind: "user", id: "U1", label: "Dana" })).toBe("<@U1>");
    expect(mentionToken({ kind: "channel", id: "C1", label: "ops" })).toBe("<#C1>");
    expect(mentionToken({ kind: "usergroup", id: "S1", label: "oncall" })).toBe("<!subteam^S1>");
    expect(mentionToken({ kind: "broadcast", id: "here", label: "here" })).toBe("<!here>");
  });
});

describe("docToRichText", () => {
  it("keeps marks, mentions, links and emoji, merging paragraphs into one section", () => {
    const block = docToRichText(
      doc(
        p(
          text("Ship ", "bold"),
          text("it", "bold", "underline"),
          text(" to "),
          mention("user", "U1", "Dana"),
          text(" in "),
          mention("channel", "C1", "ops"),
          text(" :tada: "),
          { type: "slackEmoji", attrs: { name: "wave::skin-tone-3", glyph: "👋🏼", url: null } },
        ),
        p(),
        p({
          type: "text",
          text: "docs",
          marks: [{ type: "link", attrs: { href: "https://a.co/b" } }],
        }),
      ),
      { isEmoji: (name) => name === "tada" },
    );
    expect(block).toEqual({
      type: "rich_text",
      elements: [
        {
          type: "rich_text_section",
          elements: [
            { type: "text", text: "Ship ", style: { bold: true } },
            { type: "text", text: "it", style: { bold: true, underline: true } },
            { type: "text", text: " to " },
            { type: "user", user_id: "U1" },
            { type: "text", text: " in " },
            { type: "channel", channel_id: "C1" },
            { type: "text", text: " " },
            { type: "emoji", name: "tada" },
            { type: "text", text: " " },
            { type: "emoji", name: "wave", skin_tone: 2 },
            { type: "text", text: "\n\n" },
            { type: "link", url: "https://a.co/b", text: "docs" },
          ],
        },
      ],
    });
  });

  it("flattens nested lists into indented runs and keeps quotes and code blocks", () => {
    const block = docToRichText(
      doc(
        {
          type: "orderedList",
          content: [
            {
              type: "listItem",
              content: [
                p(text("one")),
                {
                  type: "bulletList",
                  content: [{ type: "listItem", content: [p(text("nested"))] }],
                },
              ],
            },
            { type: "listItem", content: [p(text("two"))] },
          ],
        },
        { type: "blockquote", content: [p(text("quoted")), p(text("twice"))] },
        { type: "codeBlock", content: [{ type: "text", text: "a < b\n  c" }] },
        p(text("`not code` stays", "code")),
      ),
    );
    const section = (value: string) => ({
      type: "rich_text_section",
      elements: [{ type: "text", text: value }],
    });
    expect(block.elements).toEqual([
      { type: "rich_text_list", style: "ordered", indent: 0, elements: [section("one")] },
      { type: "rich_text_list", style: "bullet", indent: 1, elements: [section("nested")] },
      { type: "rich_text_list", style: "ordered", indent: 0, elements: [section("two")] },
      {
        type: "rich_text_quote",
        elements: [{ type: "text", text: "quoted\ntwice" }],
      },
      { type: "rich_text_preformatted", elements: [{ type: "text", text: "a < b\n  c" }] },
      {
        type: "rich_text_section",
        elements: [{ type: "text", text: "`not code` stays", style: { code: true } }],
      },
    ]);
  });
});

describe("docToOutgoing", () => {
  it("writes an escaped mrkdwn fallback with references and list numbering", () => {
    const outgoing = docToOutgoing(
      doc(
        p(
          text("a&b <c> "),
          text(" bold ", "bold"),
          mention("user", "U1", "Dana"),
          text(" "),
          mention("usergroup", "S1", "oncall"),
          text(" "),
          mention("broadcast", "here", "here"),
        ),
        {
          type: "orderedList",
          content: [
            { type: "listItem", content: [p(text("first"))] },
            { type: "listItem", content: [p(text("second", "italic", "strike"))] },
          ],
        },
        { type: "blockquote", content: [p(text("q"))] },
        { type: "codeBlock", content: [{ type: "text", text: "x" }] },
      ),
    );
    expect(outgoing.text).toBe(
      [
        "a&amp;b &lt;c&gt;  *bold* <@U1> <!subteam^S1> <!here>",
        "1. first",
        "2. _~second~_",
        "&gt; q",
        "```x```",
      ].join("\n"),
    );
    expect(outgoing.blocks).toHaveLength(1);
  });

  it("is empty for a blank document", () => {
    expect(docToOutgoing(doc(p(), p())).text).toBe("");
  });
});

describe("drafts", () => {
  it("round-trips readable draft text and mention tokens back into the editor", () => {
    const original = doc(p(text("hi "), mention("user", "U1", "Dana"), text(" ok", "bold")));
    const draft = docToDraft(original);
    expect(draft).toEqual({
      text: "hi @Dana *ok*",
      tokens: [{ label: "@Dana", token: "<@U1>" }],
    });
    expect(draftToDoc(draft, names)).toEqual(
      doc(p(text("hi "), mention("user", "U1", "Dana"), text(" "), text("ok", "bold"))),
    );
  });
});

describe("loading messages for editing", () => {
  it("reads mrkdwn into paragraphs, marks, mentions, quotes and code blocks", () => {
    expect(mrkdwnToDoc("*hi* <@U1> :tada:\n&gt; quoted\nafter\n```code```", names)).toEqual(
      doc(
        p(text("hi", "bold"), text(" "), mention("user", "U1", "Dana"), text(" "), {
          type: "slackEmoji",
          attrs: { name: "tada", glyph: "🎉", url: null },
        }),
        { type: "blockquote", content: [p(text("quoted"))] },
        p(text("after")),
        { type: "codeBlock", content: [{ type: "text", text: "code" }] },
      ),
    );
  });

  it("rebuilds nested lists from Slack's indented rich text", () => {
    const loaded = richTextToDoc(
      {
        type: "rich_text",
        elements: [
          {
            type: "rich_text_list",
            style: "bullet",
            indent: 0,
            elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "a" }] }],
          },
          {
            type: "rich_text_list",
            style: "ordered",
            indent: 1,
            elements: [
              {
                type: "rich_text_section",
                elements: [{ type: "text", text: "b", style: { underline: true } }],
              },
            ],
          },
          {
            type: "rich_text_list",
            style: "bullet",
            indent: 0,
            elements: [
              { type: "rich_text_section", elements: [{ type: "usergroup", usergroup_id: "S1" }] },
            ],
          },
        ],
      },
      names,
    );
    expect(loaded).toEqual(
      doc({
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              p(text("a")),
              {
                type: "orderedList",
                content: [{ type: "listItem", content: [p(text("b", "underline"))] }],
              },
            ],
          },
          { type: "listItem", content: [p(mention("usergroup", "S1", "oncall"))] },
        ],
      }),
    );
    expect(docToRichText(loaded).elements).toHaveLength(3);
  });
});
