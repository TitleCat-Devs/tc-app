import { describe, expect, it } from "vite-plus/test";

import { parseMarkdown, parseMarkdownInline } from "./markdown";

const text = (value: string) => ({ type: "text", text: value });
const para = (...children: ReadonlyArray<object>) => ({ type: "paragraph", children });

describe("parseMarkdownInline", () => {
  it("parses emphasis, code, links and Slack mentions", () => {
    expect(
      parseMarkdownInline(
        "**Bold** and *it* or _it_ ~~gone~~ `a*b` [docs](https://a.co/x) <@U1> https://b.co/y. :tada:",
      ),
    ).toEqual([
      { type: "bold", children: [text("Bold")] },
      text(" and "),
      { type: "italic", children: [text("it")] },
      text(" or "),
      { type: "italic", children: [text("it")] },
      text(" "),
      { type: "strike", children: [text("gone")] },
      text(" "),
      { type: "code", text: "a*b" },
      text(" "),
      { type: "link", url: "https://a.co/x", label: "docs" },
      text(" "),
      { type: "user", id: "U1", label: null },
      text(" "),
      { type: "link", url: "https://b.co/y", label: null },
      text(". "),
      { type: "emoji", name: "tada", glyph: "🎉" },
    ]);
  });

  it("nests emphasis and leaves intraword underscores, escapes and unsafe links as text", () => {
    expect(parseMarkdownInline("*a **b** c*")).toEqual([
      {
        type: "italic",
        children: [text("a "), { type: "bold", children: [text("b")] }, text(" c")],
      },
    ]);
    expect(parseMarkdownInline("snake_case_name \\*not\\* [x](javascript:alert)")).toEqual([
      text("snake_case_name *not* [x](javascript:alert)"),
    ]);
  });
});

describe("parseMarkdown", () => {
  it("parses headings, paragraphs, rules, quotes and code fences", () => {
    expect(
      parseMarkdown("# Title\nline one\nline two\n\n---\n> quoted\n\n```ts\nconst a = 1;\n```"),
    ).toEqual([
      { type: "heading", level: 1, children: [text("Title")] },
      para(text("line one\nline two")),
      { type: "rule" },
      { type: "quote", children: [para(text("quoted"))] },
      { type: "pre", text: "const a = 1;" },
    ]);
  });

  it("nests indented list items and keeps ordered starts", () => {
    expect(parseMarkdown("3. first\n4. second\n   - inner\n- other")).toEqual([
      {
        type: "list",
        ordered: true,
        start: 3,
        indent: 0,
        items: [
          [para(text("first"))],
          [
            para(text("second")),
            {
              type: "list",
              ordered: false,
              start: 1,
              indent: 0,
              items: [[para(text("inner"))]],
            },
          ],
        ],
      },
      { type: "list", ordered: false, start: 1, indent: 0, items: [[para(text("other"))]] },
    ]);
  });

  it("parses GitHub tables with alignment and a header row", () => {
    expect(
      parseMarkdown("| Provider | Cost |\n|:--|--:|\n| **Claude** | ~$27,700 |\n| Codex |"),
    ).toEqual([
      {
        type: "table",
        header: true,
        align: ["left", "right"],
        rows: [
          [[text("Provider")], [text("Cost")]],
          [[{ type: "bold", children: [text("Claude")] }], [text("~$27,700")]],
          [[text("Codex")], []],
        ],
      },
    ]);
  });
});
