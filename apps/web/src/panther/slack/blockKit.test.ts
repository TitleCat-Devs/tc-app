import { describe, expect, it } from "vite-plus/test";

import {
  blocksToMrkdwn,
  fieldParts,
  hasRenderableBlocks,
  richTextBlocks,
  tableBlock,
  unfurlCard,
  type SlackBlock,
  type SlackElement,
} from "./blockKit";

const section = (...elements: SlackElement[]): SlackElement => ({
  type: "rich_text_section",
  elements,
});

describe("richTextBlocks", () => {
  it("turns styled runs, mentions and emoji into nested nodes", () => {
    expect(
      richTextBlocks([
        section(
          { type: "text", text: "Ship ", style: { bold: true } },
          { type: "text", text: "it", style: { bold: true, italic: true } },
          { type: "text", text: " " },
          { type: "text", text: "npm i", style: { code: true } },
          { type: "user", user_id: "U1" },
          { type: "link", url: "https://a.co", text: "docs" },
          { type: "emoji", name: "wave", skin_tone: 3 },
          { type: "link", url: "javascript:alert(1)", text: "nope" },
        ),
      ]),
    ).toEqual([
      {
        type: "paragraph",
        children: [
          { type: "bold", children: [{ type: "text", text: "Ship " }] },
          {
            type: "bold",
            children: [{ type: "italic", children: [{ type: "text", text: "it" }] }],
          },
          { type: "text", text: " " },
          { type: "code", text: "npm i" },
          { type: "user", id: "U1", label: null },
          { type: "link", url: "https://a.co", label: "docs" },
          { type: "emoji", name: "wave::skin-tone-3", glyph: "👋🏼" },
          { type: "text", text: "nope" },
        ],
      },
    ]);
  });

  it("keeps lists, quotes and code as blocks and trims edge newlines", () => {
    expect(
      richTextBlocks([
        section({ type: "text", text: "Steps:\n" }),
        {
          type: "rich_text_list",
          style: "ordered",
          indent: 1,
          offset: 2,
          elements: [
            section({ type: "text", text: "one" }),
            section({ type: "text", text: "two" }),
          ],
        },
        { type: "rich_text_quote", elements: [{ type: "text", text: "quoted" }] },
        { type: "rich_text_preformatted", elements: [{ type: "text", text: "\nx = 1\n" }] },
        section({ type: "text", text: "\n" }),
      ]),
    ).toEqual([
      { type: "paragraph", children: [{ type: "text", text: "Steps:" }] },
      {
        type: "list",
        ordered: true,
        start: 3,
        indent: 1,
        items: [
          [{ type: "paragraph", children: [{ type: "text", text: "one" }] }],
          [{ type: "paragraph", children: [{ type: "text", text: "two" }] }],
        ],
      },
      {
        type: "quote",
        children: [{ type: "paragraph", children: [{ type: "text", text: "quoted" }] }],
      },
      { type: "pre", text: "x = 1" },
    ]);
  });

  it("shows an app's object link as an entity chip", () => {
    expect(
      richTextBlocks([
        section({
          type: "attachment_mention",
          url: "https://app.example.com/c/1",
          text: "28921 - 401 McIntyre St",
          icon_url: "https://img/icon.png",
        }),
      ]),
    ).toEqual([
      {
        type: "paragraph",
        children: [
          {
            type: "entity",
            url: "https://app.example.com/c/1",
            label: "28921 - 401 McIntyre St",
            icon: "https://img/icon.png",
          },
        ],
      },
    ]);
  });
});

const cell = (text: string, bold = false): SlackBlock => ({
  type: "rich_text",
  elements: [section({ type: "text", text, ...(bold ? { style: { bold: true } } : {}) })],
});

describe("tableBlock", () => {
  it("reads rich text and raw text cells with column alignment", () => {
    expect(
      tableBlock({
        type: "table",
        rows: [
          [cell("Provider"), { type: "raw_text", text: "Tokens" }],
          [cell("Total", true), cell("~340.9B", true)],
          [cell("Pending"), null],
        ],
        column_settings: [{}, { align: "right" }],
      }),
    ).toEqual({
      type: "table",
      header: false,
      align: [null, "right"],
      rows: [
        [[{ type: "text", text: "Provider" }], [{ type: "text", text: "Tokens" }]],
        [
          [{ type: "bold", children: [{ type: "text", text: "Total" }] }],
          [{ type: "bold", children: [{ type: "text", text: "~340.9B" }] }],
        ],
        [[{ type: "text", text: "Pending" }], []],
      ],
    });
  });

  it("flattens an empty (null) cell to nothing", () => {
    expect(blocksToMrkdwn([{ type: "table", rows: [[cell("Pending"), null]] }])).toEqual([
      "Pending | ",
    ]);
  });
});

describe("blocksToMrkdwn", () => {
  it("flattens every content block for prompts, keeping mention tokens", () => {
    expect(
      blocksToMrkdwn([
        { type: "header", text: { type: "plain_text", text: "Usage" } },
        {
          type: "rich_text",
          elements: [
            section(
              { type: "text", text: "hi " },
              { type: "user", user_id: "U1" },
              { type: "text", text: " a<b", style: { bold: true } },
            ),
            {
              type: "rich_text_list",
              style: "bullet",
              elements: [section({ type: "text", text: "item" })],
            },
          ],
        },
        { type: "table", rows: [[cell("A"), cell("B")]] },
        { type: "markdown", text: "**bold**" },
        {
          type: "actions",
          elements: [{ type: "button", text: { type: "plain_text", text: "Go" } }],
        },
      ]),
    ).toEqual(["*Usage*", "hi <@U1>* a&lt;b*\n• item", "A | B", "**bold**"]);
  });

  it("only treats known block types as renderable", () => {
    expect(hasRenderableBlocks([{ type: "rich_text" }])).toBe(true);
    expect(hasRenderableBlocks([{ type: "input" }, { type: "file" }])).toBe(false);
    expect(hasRenderableBlocks(undefined)).toBe(false);
  });
});

describe("unfurlCard", () => {
  // The shape TitleCat's app unfurl sends for a title commitment link.
  const attachment = {
    from_url: "https://app.example.com/c/1",
    app_unfurl_url: "https://app.example.com/c/1",
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: "*28921 - 401 McIntyre St*\n:round_pushpin: Golden, CO" },
      },
      {
        type: "section",
        fields: [
          { type: "mrkdwn", text: "*County:*\nJefferson" },
          { type: "mrkdwn", text: "*Status:*\n:white_check_mark: Completed" },
        ],
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            text: { type: "plain_text", text: "Open" },
            url: "https://app.example.com/c/1",
          },
          { type: "button", text: { type: "plain_text", text: "Ask Kit" }, value: "28921" },
        ],
      },
    ],
  } as const;

  it("lays out title, subtitle, fields and footer buttons like a work object", () => {
    const card = unfurlCard(attachment, [
      {
        type: "rich_text",
        elements: [
          section({
            type: "attachment_mention",
            url: "https://app.example.com/c/1",
            text: "28921",
            icon_url: "https://img/icon.png",
            product_name: "TitleCat",
          }),
        ],
      },
    ]);
    expect(card).toMatchObject({
      url: "https://app.example.com/c/1",
      title: "28921 - 401 McIntyre St",
      subtitle: [":round_pushpin: Golden, CO"],
      fields: [
        { label: "County", value: "Jefferson" },
        { label: "Status", value: ":white_check_mark: Completed" },
      ],
      rest: [],
      icon: "https://img/icon.png",
      source: "TitleCat",
    });
    expect(card?.actions.map((action) => action.url ?? null)).toEqual([
      "https://app.example.com/c/1",
      null,
    ]);
  });

  it("has no card without blocks", () => {
    expect(unfurlCard({ from_url: "https://a.co" }, undefined)).toBeNull();
  });

  it("splits field labels on their own line or inline", () => {
    expect(fieldParts("*Team:*\nExact Title")).toEqual({ label: "Team", value: "Exact Title" });
    expect(fieldParts("*Owner* Ana")).toEqual({ label: "Owner", value: "Ana" });
    expect(fieldParts("just text")).toEqual({ label: "", value: "just text" });
  });
});
