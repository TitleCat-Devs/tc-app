import type { RichBlock, TableAlign } from "./blockKit";
import { emojiFor } from "./emoji";
import { angleToken, type MrkdwnNode } from "./mrkdwn";

// Standard Markdown (CommonMark plus GitHub tables and strikethrough) for Slack's `markdown`
// block, which apps and agents use for long formatted replies. Like mrkdwn, it parses into nodes
// that render as React elements, never as HTML.

const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING = /^\s{0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}> ?/;
const LIST_ITEM = /^(\s*)([-*+]|(\d{1,9})[.)])(\s+(.*))?$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const indentOf = (line: string) => /^\s*/.exec(line)![0].length;

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

const isTableStart = (lines: ReadonlyArray<string>, index: number) =>
  lines[index]!.includes("|") &&
  index + 1 < lines.length &&
  lines[index + 1]!.includes("-") &&
  TABLE_SEPARATOR.test(lines[index + 1]!);

function startsBlock(lines: ReadonlyArray<string>, index: number) {
  const line = lines[index]!;
  return (
    FENCE_OPEN.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    LIST_ITEM.test(line) ||
    isTableStart(lines, index)
  );
}

function columnAlign(cell: string): TableAlign {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  return left ? "left" : null;
}

function parseList(
  lines: ReadonlyArray<string>,
  start: number,
): { readonly block: RichBlock; readonly next: number } {
  const first = LIST_ITEM.exec(lines[start]!)!;
  const baseIndent = first[1]!.length;
  const ordered = first[3] !== undefined;
  const items: { lines: string[]; contentIndent: number }[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index]!;
    const item = LIST_ITEM.exec(line);
    if (item !== null && item[1]!.length <= baseIndent + 1 && (item[3] !== undefined) === ordered) {
      items.push({
        lines: [item[5] ?? ""],
        contentIndent: item[1]!.length + item[2]!.length + Math.min(item[4]?.length ?? 1, 4),
      });
      index++;
      continue;
    }
    if (item !== null && item[1]!.length <= baseIndent + 1) break;
    const current = items.at(-1)!;
    if (line.trim() === "") {
      let next = index + 1;
      while (next < lines.length && lines[next]!.trim() === "") next++;
      if (next < lines.length && indentOf(lines[next]!) > baseIndent) {
        current.lines.push("");
        index++;
        continue;
      }
      const sibling = next < lines.length ? LIST_ITEM.exec(lines[next]!) : null;
      if (
        sibling !== null &&
        sibling[1]!.length === baseIndent &&
        (sibling[3] !== undefined) === ordered
      ) {
        index = next;
        continue;
      }
      break;
    }
    if (indentOf(line) > baseIndent) {
      current.lines.push(line.slice(Math.min(current.contentIndent, indentOf(line))));
      index++;
      continue;
    }
    // A lazy continuation line belongs to the item's paragraph.
    if (!startsBlock(lines, index) && current.lines.at(-1)?.trim() !== "") {
      current.lines.push(line);
      index++;
      continue;
    }
    break;
  }
  return {
    block: {
      type: "list",
      ordered,
      start: ordered ? Number(first[3]) : 1,
      indent: 0,
      items: items.map((item) => parseBlocks(item.lines)),
    },
    next: index,
  };
}

function parseBlocks(lines: ReadonlyArray<string>): RichBlock[] {
  const blocks: RichBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.trim() === "") {
      index++;
      continue;
    }
    const fence = FENCE_OPEN.exec(line);
    if (fence !== null) {
      const marker = fence[1]!;
      const body: string[] = [];
      index++;
      while (
        index < lines.length &&
        !new RegExp(`^\\s{0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`).test(
          lines[index]!,
        )
      ) {
        body.push(lines[index]!);
        index++;
      }
      index++;
      blocks.push({ type: "pre", text: body.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      blocks.push({
        type: "heading",
        level: heading[1]!.length,
        children: parseMarkdownInline(heading[2] ?? ""),
      });
      index++;
      continue;
    }
    // Before lists: `- - -` is a rule, not a list item.
    if (RULE.test(line)) {
      blocks.push({ type: "rule" });
      index++;
      continue;
    }
    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && QUOTE.test(lines[index]!)) {
        quoted.push(lines[index]!.replace(QUOTE, ""));
        index++;
      }
      blocks.push({ type: "quote", children: parseBlocks(quoted) });
      continue;
    }
    if (isTableStart(lines, index)) {
      const header = splitRow(line);
      const align = splitRow(lines[index + 1]!).map(columnAlign);
      const rows = [header];
      index += 2;
      while (index < lines.length && lines[index]!.includes("|") && lines[index]!.trim() !== "") {
        rows.push(splitRow(lines[index]!));
        index++;
      }
      blocks.push({
        type: "table",
        header: true,
        align: header.map((_, column) => align[column] ?? null),
        rows: rows.map((row) => header.map((_, column) => parseMarkdownInline(row[column] ?? ""))),
      });
      continue;
    }
    if (LIST_ITEM.test(line)) {
      const { block, next } = parseList(lines, index);
      blocks.push(block);
      index = next;
      continue;
    }
    const text: string[] = [];
    while (index < lines.length && lines[index]!.trim() !== "") {
      if (text.length > 0 && startsBlock(lines, index)) break;
      text.push(lines[index]!.trim());
      index++;
    }
    blocks.push({ type: "paragraph", children: parseMarkdownInline(text.join("\n")) });
  }
  return blocks;
}

export function parseMarkdown(source: string): RichBlock[] {
  return parseBlocks(source.replace(/\r\n?/g, "\n").split("\n"));
}

const ESCAPABLE = /[!-/:-@[-`{-~]/;
const CODE_SPAN = /^(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/;
const LINK = /^\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/;
const AUTOLINK = /^<((?:https?|mailto):[^>\s]+)>/i;
const SLACK_TOKEN = /^<([@#!][^<>\n]+)>/;
const BARE_URL = /^https?:\/\/[^\s<]+/i;
const EMOJI = /^:([a-z0-9_+'-]+(?:::skin-tone-[2-6])?):/;
const SAFE_URL = /^(?:https?:|mailto:)/i;
const WORD = /[\p{L}\p{N}]/u;

const DELIMITERS = [
  ["**", "bold"],
  ["__", "bold"],
  ["~~", "strike"],
  ["*", "italic"],
  ["_", "italic"],
  ["~", "strike"],
] as const;

const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);
const isWord = (char: string | undefined) => char !== undefined && WORD.test(char);

function closingDelimiter(source: string, open: number, delimiter: string): number {
  const after = open + delimiter.length;
  if (isSpace(source[after])) return -1;
  if (delimiter[0] === "_" && isWord(source[open - 1])) return -1;
  const single = delimiter.length === 1;
  for (let index = after + 1; index < source.length; index++) {
    if (source[index] === "`") {
      const code = CODE_SPAN.exec(source.slice(index));
      if (code !== null) {
        index += code[0].length - 1;
        continue;
      }
    }
    if (!source.startsWith(delimiter, index) || isSpace(source[index - 1])) continue;
    if (single && (source[index + 1] === delimiter || source[index - 1] === delimiter)) {
      while (source[index + 1] === delimiter) index++;
      continue;
    }
    if (delimiter[0] === "_" && isWord(source[index + delimiter.length])) continue;
    return index;
  }
  return -1;
}

const plainLabel = (nodes: ReadonlyArray<MrkdwnNode>): string =>
  nodes
    .map((node) => {
      if (node.type === "text" || node.type === "code") return node.text;
      if (node.type === "bold" || node.type === "italic" || node.type === "strike") {
        return plainLabel(node.children);
      }
      if (node.type === "link") return node.label ?? node.url;
      if (node.type === "emoji") return node.glyph ?? `:${node.name}:`;
      return "";
    })
    .join("");

export function parseMarkdownInline(source: string): MrkdwnNode[] {
  const nodes: MrkdwnNode[] = [];
  let text = "";
  const push = (node: MrkdwnNode) => {
    if (text !== "") nodes.push({ type: "text", text });
    text = "";
    nodes.push(node);
  };
  for (let index = 0; index < source.length; index++) {
    const char = source[index]!;
    const rest = source.slice(index);
    if (char === "\\" && ESCAPABLE.test(source[index + 1] ?? "")) {
      text += source[index + 1];
      index++;
      continue;
    }
    if (char === "`") {
      const code = CODE_SPAN.exec(rest);
      if (code !== null) {
        push({ type: "code", text: code[2]!.replace(/^ (.+) $/, "$1") });
        index += code[0].length - 1;
        continue;
      }
      const run = /^`+/.exec(rest)![0];
      text += run;
      index += run.length - 1;
      continue;
    }
    const link = char === "[" ? LINK.exec(rest) : char === "!" ? LINK.exec(rest.slice(1)) : null;
    if (link !== null && SAFE_URL.test(link[2]!)) {
      const label = plainLabel(parseMarkdownInline(link[1]!));
      push({ type: "link", url: link[2]!, label: label || null });
      index += link[0].length - (char === "!" ? 0 : 1);
      continue;
    }
    if (char === "<") {
      const auto = AUTOLINK.exec(rest);
      const token = auto === null ? SLACK_TOKEN.exec(rest) : null;
      if (auto !== null) {
        push({ type: "link", url: auto[1]!, label: null });
        index += auto[0].length - 1;
        continue;
      }
      if (token !== null) {
        push(angleToken(token[1]!));
        index += token[0].length - 1;
        continue;
      }
    }
    if ((char === "h" || char === "H") && !isWord(source[index - 1])) {
      const url = BARE_URL.exec(rest);
      if (url !== null) {
        const trimmed = url[0].replace(/[.,;:!?'")\]]+$/, "");
        push({ type: "link", url: trimmed, label: null });
        index += trimmed.length - 1;
        continue;
      }
    }
    const delimiter = DELIMITERS.find(([marker]) => rest.startsWith(marker));
    if (delimiter !== undefined) {
      const [marker, type] = delimiter;
      const close = closingDelimiter(source, index, marker);
      if (close !== -1) {
        push({ type, children: parseMarkdownInline(source.slice(index + marker.length, close)) });
        index = close + marker.length - 1;
        continue;
      }
      text += marker;
      index += marker.length - 1;
      continue;
    }
    if (char === ":") {
      const emoji = EMOJI.exec(rest);
      if (emoji !== null) {
        push({ type: "emoji", name: emoji[1]!, glyph: emojiFor(emoji[1]!) ?? null });
        index += emoji[0].length - 1;
        continue;
      }
    }
    text += char;
  }
  if (text !== "") nodes.push({ type: "text", text });
  return nodes;
}
