import type { JSONContent } from "@tiptap/core";

import type { ComposerToken } from "./slackLogic";
import { parseMrkdwn, type MrkdwnNode } from "./mrkdwn";

// The composer edits a Tiptap document. Sending turns it into a Slack `rich_text` block, which
// keeps underline and lists, plus a mrkdwn `text` fallback for notifications and older clients.

export interface RichTextStyle {
  readonly bold?: true;
  readonly italic?: true;
  readonly strike?: true;
  readonly code?: true;
  readonly underline?: true;
}

export type RichTextInline =
  | { readonly type: "text"; readonly text: string; readonly style?: RichTextStyle }
  | {
      readonly type: "link";
      readonly url: string;
      readonly text?: string;
      readonly style?: RichTextStyle;
    }
  | { readonly type: "user"; readonly user_id: string }
  | { readonly type: "channel"; readonly channel_id: string }
  | { readonly type: "usergroup"; readonly usergroup_id: string }
  | { readonly type: "broadcast"; readonly range: string }
  | { readonly type: "emoji"; readonly name: string; readonly skin_tone?: number };

export interface RichTextSection {
  readonly type: "rich_text_section";
  readonly elements: ReadonlyArray<RichTextInline>;
}

export type RichTextElement =
  | RichTextSection
  | {
      readonly type: "rich_text_list";
      readonly style: "bullet" | "ordered";
      readonly indent: number;
      readonly elements: ReadonlyArray<RichTextSection>;
    }
  | { readonly type: "rich_text_quote"; readonly elements: ReadonlyArray<RichTextInline> }
  | { readonly type: "rich_text_preformatted"; readonly elements: ReadonlyArray<RichTextInline> };

export interface RichTextBlock {
  readonly type: "rich_text";
  readonly elements: ReadonlyArray<RichTextElement>;
}

/** Attributes of the composer's `slackMention` node. */
export interface MentionAttrs {
  readonly kind: "user" | "channel" | "usergroup" | "broadcast";
  /** User, channel or user group ID, or the broadcast range (`here`, `channel`, `everyone`). */
  readonly id: string;
  /** Shown without the sigil: a person's name, a channel name or a group handle. */
  readonly label: string;
}

/** Attributes of the composer's `slackEmoji` node. */
export interface EmojiAttrs {
  /** Slack shortcode, with `::skin-tone-N` when a tone was picked. */
  readonly name: string;
  readonly glyph: string | null;
  readonly url: string | null;
}

const MARKS = ["code", "bold", "italic", "strike", "underline"] as const;
type MarkName = (typeof MARKS)[number];

const SIGIL: Readonly<Record<MentionAttrs["kind"], string>> = {
  user: "@",
  channel: "#",
  usergroup: "@",
  broadcast: "@",
};

/** How a mention reads in the composer and in drafts: `@Ana`, `#general`, `@here`. */
export const mentionLabel = (attrs: MentionAttrs) => `${SIGIL[attrs.kind]}${attrs.label}`;

/** The mrkdwn token Slack expects for a mention. */
export function mentionToken(attrs: MentionAttrs): string {
  switch (attrs.kind) {
    case "user":
      return `<@${attrs.id}>`;
    case "channel":
      return `<#${attrs.id}>`;
    case "usergroup":
      return `<!subteam^${attrs.id}>`;
    case "broadcast":
      return `<!${attrs.id}>`;
  }
}

const escapeMrkdwn = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const SKIN_TONE = /^(.+)::skin-tone-([2-6])$/;

function emojiElement(name: string): RichTextInline {
  const toned = SKIN_TONE.exec(name);
  return toned === null
    ? { type: "emoji", name }
    : { type: "emoji", name: toned[1]!, skin_tone: Number(toned[2]) - 1 };
}

const TYPED_EMOJI = /:([a-z0-9_+'-]+(?:::skin-tone-[2-6])?):/g;

export interface SerializeOptions {
  /** Whether a typed `:name:` is an emoji Slack knows; matches become emoji elements. */
  readonly isEmoji?: (name: string) => boolean;
}

function marksOf(node: JSONContent) {
  const marks = new Set<MarkName>();
  let link: string | null = null;
  for (const mark of node.marks ?? []) {
    if (mark.type === "link" && typeof mark.attrs?.href === "string") link = mark.attrs.href;
    else if ((MARKS as ReadonlyArray<string>).includes(mark.type)) marks.add(mark.type as MarkName);
  }
  return { marks, link };
}

const styleOf = (marks: ReadonlySet<MarkName>): RichTextStyle | undefined => {
  if (marks.size === 0) return undefined;
  const style: Record<string, true> = {};
  for (const mark of MARKS) if (marks.has(mark)) style[mark] = true;
  return style;
};

const sameStyle = (a: RichTextStyle | undefined, b: RichTextStyle | undefined) =>
  MARKS.every((mark) => a?.[mark] === b?.[mark]);

function pushInline(out: RichTextInline[], element: RichTextInline) {
  const last = out.at(-1);
  if (
    element.type === "text" &&
    last?.type === "text" &&
    sameStyle(last.style, element.style) &&
    element.text !== ""
  ) {
    out[out.length - 1] = { ...last, text: last.text + element.text };
    return;
  }
  if (element.type === "text" && element.text === "") return;
  out.push(element);
}

function inlineElements(
  content: ReadonlyArray<JSONContent>,
  options: SerializeOptions,
  out: RichTextInline[] = [],
) {
  for (const node of content) {
    if (node.type === "hardBreak") {
      pushInline(out, { type: "text", text: "\n" });
    } else if (node.type === "slackMention") {
      const attrs = node.attrs as MentionAttrs;
      if (attrs.kind === "user") out.push({ type: "user", user_id: attrs.id });
      else if (attrs.kind === "channel") out.push({ type: "channel", channel_id: attrs.id });
      else if (attrs.kind === "usergroup") {
        out.push({ type: "usergroup", usergroup_id: attrs.id });
      } else out.push({ type: "broadcast", range: attrs.id });
    } else if (node.type === "slackEmoji") {
      out.push(emojiElement((node.attrs as EmojiAttrs).name));
    } else if (node.type === "text" && node.text) {
      const { marks, link } = marksOf(node);
      const style = styleOf(marks);
      if (link !== null) {
        out.push({
          type: "link",
          url: link,
          ...(node.text === link ? {} : { text: node.text }),
          ...(style ? { style } : {}),
        });
        continue;
      }
      const isEmoji = options.isEmoji;
      if (isEmoji === undefined || marks.has("code")) {
        pushInline(out, { type: "text", text: node.text, ...(style ? { style } : {}) });
        continue;
      }
      let rest = 0;
      for (const match of node.text.matchAll(TYPED_EMOJI)) {
        if (!isEmoji(match[1]!)) continue;
        const before = node.text.slice(rest, match.index);
        pushInline(out, { type: "text", text: before, ...(style ? { style } : {}) });
        out.push(emojiElement(match[1]!));
        rest = match.index + match[0].length;
      }
      pushInline(out, { type: "text", text: node.text.slice(rest), ...(style ? { style } : {}) });
    }
  }
  return out;
}

/** Inline content of consecutive textblocks, one line each, as Slack writes paragraphs. */
function joinedLines(blocks: ReadonlyArray<JSONContent>, options: SerializeOptions) {
  const out: RichTextInline[] = [];
  blocks.forEach((block, index) => {
    if (index > 0) pushInline(out, { type: "text", text: "\n" });
    inlineElements(block.content ?? [], options, out);
  });
  return out;
}

/** Every textblock inside `node`, in order, for containers Slack can't nest. */
function textblocks(node: JSONContent): JSONContent[] {
  if (node.type === "paragraph" || node.type === "codeBlock") return [node];
  return (node.content ?? []).flatMap(textblocks);
}

const textOf = (node: JSONContent): string =>
  node.type === "text" ? (node.text ?? "") : (node.content ?? []).map(textOf).join("");

interface FlatItem {
  readonly style: "bullet" | "ordered";
  readonly indent: number;
  readonly section: RichTextSection;
}

function flattenList(list: JSONContent, indent: number, options: SerializeOptions): FlatItem[] {
  const style = list.type === "orderedList" ? "ordered" : "bullet";
  return (list.content ?? []).flatMap((item) => {
    const own = (item.content ?? []).filter(
      (child) => child.type !== "bulletList" && child.type !== "orderedList",
    );
    const nested = (item.content ?? []).filter(
      (child) => child.type === "bulletList" || child.type === "orderedList",
    );
    return [
      {
        style,
        indent,
        section: {
          type: "rich_text_section",
          elements: joinedLines(own.flatMap(textblocks), options),
        },
      } satisfies FlatItem,
      ...nested.flatMap((child) => flattenList(child, indent + 1, options)),
    ];
  });
}

const isBlank = (node: JSONContent) =>
  node.type === "paragraph" && (node.content ?? []).length === 0;

/** Trims leading and trailing empty paragraphs. */
function trimmed(doc: JSONContent) {
  const content = [...(doc.content ?? [])];
  while (content.length > 0 && isBlank(content[0]!)) content.shift();
  while (content.length > 0 && isBlank(content.at(-1)!)) content.pop();
  return content;
}

/** The Slack `rich_text` block for a composer document. */
export function docToRichText(doc: JSONContent, options: SerializeOptions = {}): RichTextBlock {
  const elements: RichTextElement[] = [];
  let paragraphs: JSONContent[] = [];
  const flush = () => {
    if (paragraphs.length === 0) return;
    elements.push({ type: "rich_text_section", elements: joinedLines(paragraphs, options) });
    paragraphs = [];
  };
  for (const node of trimmed(doc)) {
    if (node.type === "paragraph") {
      paragraphs.push(node);
      continue;
    }
    flush();
    if (node.type === "codeBlock") {
      elements.push({
        type: "rich_text_preformatted",
        elements: [{ type: "text", text: textOf(node) }],
      });
    } else if (node.type === "blockquote") {
      elements.push({
        type: "rich_text_quote",
        elements: joinedLines(textblocks(node), options),
      });
    } else if (node.type === "bulletList" || node.type === "orderedList") {
      for (const item of flattenList(node, 0, options)) {
        const last = elements.at(-1);
        if (
          last?.type === "rich_text_list" &&
          last.style === item.style &&
          last.indent === item.indent
        ) {
          elements[elements.length - 1] = { ...last, elements: [...last.elements, item.section] };
        } else {
          elements.push({
            type: "rich_text_list",
            style: item.style,
            indent: item.indent,
            elements: [item.section],
          });
        }
      }
    }
  }
  flush();
  return { type: "rich_text", elements };
}

export interface MrkdwnOptions {
  /** Drafts keep mentions readable (`@Ana`) and list them as tokens, and skip entity escaping. */
  readonly forDraft?: boolean;
}

function wrapStyle(body: string, style: RichTextStyle, code: boolean) {
  let wrapped = code && style.code ? `\`${body}\`` : body;
  if (style.strike) wrapped = `~${wrapped}~`;
  if (style.italic) wrapped = `_${wrapped}_`;
  if (style.bold) wrapped = `*${wrapped}*`;
  return wrapped;
}

function inlineToMrkdwn(
  elements: ReadonlyArray<RichTextInline>,
  { forDraft = false }: MrkdwnOptions,
  tokens: ComposerToken[],
  mentionLabels: ReadonlyMap<string, string>,
): string {
  const escape = forDraft ? (text: string) => text : escapeMrkdwn;
  return elements
    .map((element) => {
      switch (element.type) {
        case "text": {
          const text = escape(element.text);
          if (element.style === undefined) return text;
          // Markers must hug the text: Slack ignores `* bold*`, so whitespace stays outside.
          const [, lead = "", inner = "", trail = ""] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
          return inner === "" ? text : lead + wrapStyle(inner, element.style, true) + trail;
        }
        case "link": {
          const body =
            element.text === undefined
              ? `<${element.url}>`
              : `<${element.url}|${escape(element.text)}>`;
          return element.style === undefined ? body : wrapStyle(body, element.style, false);
        }
        case "emoji":
          return element.skin_tone === undefined
            ? `:${element.name}:`
            : `:${element.name}::skin-tone-${element.skin_tone + 1}:`;
        default: {
          const token =
            element.type === "user"
              ? `<@${element.user_id}>`
              : element.type === "channel"
                ? `<#${element.channel_id}>`
                : element.type === "usergroup"
                  ? `<!subteam^${element.usergroup_id}>`
                  : `<!${element.range}>`;
          if (!forDraft) return token;
          const label = mentionLabels.get(token) ?? token;
          if (!tokens.some((existing) => existing.label === label)) tokens.push({ label, token });
          return label;
        }
      }
    })
    .join("");
}

function collectMentionLabels(doc: JSONContent, labels = new Map<string, string>()) {
  if (doc.type === "slackMention") {
    const attrs = doc.attrs as MentionAttrs;
    labels.set(mentionToken(attrs), mentionLabel(attrs));
  }
  for (const child of doc.content ?? []) collectMentionLabels(child, labels);
  return labels;
}

/**
 * The mrkdwn for a rich text block: Slack's `text` fallback, or with `forDraft`, the readable form
 * saved as a draft (`@Ana` plus tokens) that encodeOutgoing turns back into Slack text.
 */
function richTextToMrkdwn(
  block: RichTextBlock,
  options: MrkdwnOptions = {},
  mentionLabels: ReadonlyMap<string, string> = new Map(),
): { readonly text: string; readonly tokens: ComposerToken[] } {
  const tokens: ComposerToken[] = [];
  const inline = (elements: ReadonlyArray<RichTextInline>) =>
    inlineToMrkdwn(elements, options, tokens, mentionLabels);
  const lines: string[] = [];
  const counters = new Map<number, number>();
  for (const element of block.elements) {
    if (element.type !== "rich_text_list") counters.clear();
    switch (element.type) {
      case "rich_text_section":
        lines.push(inline(element.elements));
        break;
      case "rich_text_quote":
        lines.push(
          inline(element.elements)
            .split("\n")
            .map((line) => `${options.forDraft ? ">" : "&gt;"} ${line}`)
            .join("\n"),
        );
        break;
      case "rich_text_preformatted":
        lines.push(`\`\`\`${inline(element.elements)}\`\`\``);
        break;
      case "rich_text_list": {
        for (const depth of counters.keys()) if (depth > element.indent) counters.delete(depth);
        for (const item of element.elements) {
          const pad = "    ".repeat(element.indent);
          let bullet = "• ";
          if (element.style === "ordered") {
            const next = (counters.get(element.indent) ?? 0) + 1;
            counters.set(element.indent, next);
            bullet = `${next}. `;
          }
          lines.push(pad + bullet + inline(item.elements));
        }
        break;
      }
    }
  }
  return { text: lines.join("\n"), tokens };
}

export interface OutgoingMessage {
  /** mrkdwn fallback with `<@U…>` / `<#C…>` references. */
  readonly text: string;
  readonly blocks: ReadonlyArray<RichTextBlock>;
}

/** What chat.postMessage receives for a composer document; empty text means nothing to send. */
export function docToOutgoing(doc: JSONContent, options: SerializeOptions = {}): OutgoingMessage {
  const block = docToRichText(doc, options);
  return { text: richTextToMrkdwn(block).text.trim(), blocks: [block] };
}

/** The readable draft form of a composer document, as Drafts & sent stores it. */
export function docToDraft(doc: JSONContent, options: SerializeOptions = {}) {
  const block = docToRichText(doc, options);
  return richTextToMrkdwn(block, { forDraft: true }, collectMentionLabels(doc));
}

export interface MentionResolver {
  readonly user: (id: string) => string | undefined;
  readonly channel: (id: string) => string | undefined;
  readonly usergroup: (id: string) => string | undefined;
  readonly emoji: (name: string) => Pick<EmojiAttrs, "glyph" | "url">;
}

const paragraph = (content: JSONContent[]): JSONContent =>
  content.length === 0 ? { type: "paragraph" } : { type: "paragraph", content };

/** Splits inline content at `\n` text into paragraphs. */
function toParagraphs(inline: ReadonlyArray<JSONContent>): JSONContent[] {
  const paragraphs: JSONContent[] = [];
  let current: JSONContent[] = [];
  for (const node of inline) {
    if (node.type !== "text" || !node.text?.includes("\n")) {
      current.push(node);
      continue;
    }
    node.text.split("\n").forEach((part, index) => {
      if (index > 0) {
        paragraphs.push(paragraph(current));
        current = [];
      }
      if (part !== "") current.push({ ...node, text: part });
    });
  }
  paragraphs.push(paragraph(current));
  return paragraphs;
}

const withMarks = (node: JSONContent, marks: ReadonlyArray<{ type: string; attrs?: object }>) =>
  marks.length === 0 ? node : { ...node, marks: [...(node.marks ?? []), ...marks] };

function mention(attrs: MentionAttrs): JSONContent {
  return { type: "slackMention", attrs: { ...attrs } };
}

function emojiNode(name: string, names: MentionResolver): JSONContent {
  return { type: "slackEmoji", attrs: { name, ...names.emoji(name) } };
}

function richInlineToNodes(
  elements: ReadonlyArray<RichTextInline>,
  names: MentionResolver,
): JSONContent[] {
  return elements.flatMap((element): JSONContent[] => {
    switch (element.type) {
      case "text":
      case "link": {
        const text = element.type === "link" ? (element.text ?? element.url) : element.text;
        if (text === "") return [];
        const marks = MARKS.filter((mark) => element.style?.[mark]).map((type) => ({ type }));
        const linkMark =
          element.type === "link" ? [{ type: "link", attrs: { href: element.url } }] : [];
        return [withMarks({ type: "text", text }, [...marks, ...linkMark])];
      }
      case "user":
        return [
          mention({
            kind: "user",
            id: element.user_id,
            label: names.user(element.user_id) ?? element.user_id,
          }),
        ];
      case "channel":
        return [
          mention({
            kind: "channel",
            id: element.channel_id,
            label: names.channel(element.channel_id) ?? element.channel_id,
          }),
        ];
      case "usergroup":
        return [
          mention({
            kind: "usergroup",
            id: element.usergroup_id,
            label: names.usergroup(element.usergroup_id) ?? element.usergroup_id,
          }),
        ];
      case "broadcast":
        return [mention({ kind: "broadcast", id: element.range, label: element.range })];
      case "emoji":
        return [
          emojiNode(
            element.skin_tone === undefined
              ? element.name
              : `${element.name}::skin-tone-${element.skin_tone + 1}`,
            names,
          ),
        ];
    }
  });
}

function listToNodes(
  lists: ReadonlyArray<Extract<RichTextElement, { type: "rich_text_list" }>>,
  names: MentionResolver,
): JSONContent[] {
  // Slack flattens nesting into consecutive lists with an indent; rebuild the tree.
  const roots: JSONContent[] = [];
  const stack: Array<{ indent: number; list: JSONContent }> = [];
  for (const list of lists) {
    while (stack.length > 0 && stack.at(-1)!.indent >= list.indent) {
      if (stack.at(-1)!.indent === list.indent && stack.at(-1)!.list.type === listType(list)) break;
      stack.pop();
    }
    let target = stack.at(-1);
    if (target === undefined || target.indent !== list.indent) {
      const created: JSONContent = { type: listType(list), content: [] };
      const parentItem = target?.list.content?.at(-1);
      if (parentItem !== undefined) parentItem.content = [...(parentItem.content ?? []), created];
      else roots.push(created);
      target = { indent: list.indent, list: created };
      stack.push(target);
    }
    for (const item of list.elements) {
      target.list.content!.push({
        type: "listItem",
        content: toParagraphs(richInlineToNodes(item.elements, names)),
      });
    }
  }
  return roots;
}

const listType = (list: { readonly style: "bullet" | "ordered" }) =>
  list.style === "ordered" ? "orderedList" : "bulletList";

/** A composer document for a Slack `rich_text` block. */
export function richTextToDoc(block: RichTextBlock, names: MentionResolver): JSONContent {
  const content: JSONContent[] = [];
  const elements = block.elements;
  for (let index = 0; index < elements.length; index++) {
    const element = elements[index]!;
    switch (element.type) {
      case "rich_text_section":
        content.push(...toParagraphs(richInlineToNodes(element.elements, names)));
        break;
      case "rich_text_quote":
        content.push({
          type: "blockquote",
          content: toParagraphs(richInlineToNodes(element.elements, names)),
        });
        break;
      case "rich_text_preformatted": {
        const text = element.elements
          .map((inline) =>
            inline.type === "text" ? inline.text : inline.type === "link" ? inline.url : "",
          )
          .join("");
        content.push(
          text === ""
            ? { type: "codeBlock" }
            : { type: "codeBlock", content: [{ type: "text", text }] },
        );
        break;
      }
      case "rich_text_list": {
        const run = [element];
        while (elements[index + 1]?.type === "rich_text_list") {
          run.push(elements[++index] as typeof element);
        }
        content.push(...listToNodes(run, names));
        break;
      }
    }
  }
  if (content.length === 0) content.push({ type: "paragraph" });
  return { type: "doc", content };
}

type MarkSpec = { type: string; attrs?: object };

function mrkdwnInline(
  nodes: ReadonlyArray<MrkdwnNode>,
  names: MentionResolver,
  marks: ReadonlyArray<MarkSpec>,
  blocks: JSONContent[],
  inline: JSONContent[],
): JSONContent[] {
  let current = inline;
  const flush = () => {
    blocks.push(...toParagraphs(current));
    current = [];
  };
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        if (node.text !== "") current.push(withMarks({ type: "text", text: node.text }, marks));
        break;
      case "bold":
      case "italic":
      case "strike":
        current = mrkdwnInline(node.children, names, [...marks, { type: node.type }], [], current);
        break;
      case "code":
        current.push(withMarks({ type: "text", text: node.text }, [...marks, { type: "code" }]));
        break;
      case "link":
        current.push(
          withMarks({ type: "text", text: node.label ?? node.url }, [
            ...marks,
            { type: "link", attrs: { href: node.url } },
          ]),
        );
        break;
      case "user":
        current.push(
          mention({
            kind: "user",
            id: node.id,
            label: names.user(node.id) ?? node.label ?? node.id,
          }),
        );
        break;
      case "channel":
        current.push(
          mention({
            kind: "channel",
            id: node.id,
            label: names.channel(node.id) ?? node.label ?? node.id,
          }),
        );
        break;
      case "usergroup":
        current.push(
          mention({
            kind: "usergroup",
            id: node.id,
            label: names.usergroup(node.id) ?? node.label?.replace(/^@/, "") ?? node.id,
          }),
        );
        break;
      case "broadcast":
        current.push(mention({ kind: "broadcast", id: node.name, label: node.name }));
        break;
      case "emoji":
        current.push(emojiNode(node.name, names));
        break;
      case "pre":
        flushTrailingNewline(current);
        flush();
        blocks.push(
          node.text === ""
            ? { type: "codeBlock" }
            : {
                type: "codeBlock",
                content: [{ type: "text", text: node.text.replace(/^\n/, "") }],
              },
        );
        break;
      case "quote": {
        flushTrailingNewline(current);
        flush();
        const quoted: JSONContent[] = [];
        const rest = mrkdwnInline(node.children, names, marks, quoted, []);
        quoted.push(...toParagraphs(rest));
        blocks.push({ type: "blockquote", content: quoted.filter((child) => !isBlank(child)) });
        break;
      }
    }
  }
  return current;
}

/** A block boundary already ends the line, so the newline before it would add an empty line. */
function flushTrailingNewline(inline: JSONContent[]) {
  const last = inline.at(-1);
  if (last?.type === "text" && last.text?.endsWith("\n")) {
    const text = last.text.slice(0, -1);
    if (text === "") inline.pop();
    else inline[inline.length - 1] = { ...last, text };
  }
}

/** A composer document for mrkdwn text, as from a message without rich text or a saved draft. */
export function mrkdwnToDoc(text: string, names: MentionResolver): JSONContent {
  const blocks: JSONContent[] = [];
  const rest = mrkdwnInline(parseMrkdwn(text), names, [], blocks, []);
  // A newline right after a quote or code block belongs to that block's line.
  if (rest[0]?.type === "text" && rest[0].text?.startsWith("\n") && blocks.length > 0) {
    const text = rest[0].text.slice(1);
    if (text === "") rest.shift();
    else rest[0] = { ...rest[0], text };
  }
  if (rest.length > 0 || blocks.length === 0) blocks.push(...toParagraphs(rest));
  return { type: "doc", content: blocks };
}

/**
 * A composer document for a saved draft: its readable text with each mention label put back as
 * the token it stood for, then read as mrkdwn.
 */
export function draftToDoc(
  draft: { readonly text: string; readonly tokens: ReadonlyArray<ComposerToken> },
  names: MentionResolver,
): JSONContent {
  let text = draft.text;
  const sorted = [...draft.tokens].sort((a, b) => b.label.length - a.label.length);
  for (const { label, token } of sorted) text = text.split(label).join(token);
  return mrkdwnToDoc(text, names);
}

/** The message's first `rich_text` block, which Slack's own clients write for typed messages. */
export function messageRichText(message: {
  readonly blocks?: ReadonlyArray<{ readonly type: string }>;
}): RichTextBlock | undefined {
  return message.blocks?.find((block): block is RichTextBlock => block.type === "rich_text");
}
