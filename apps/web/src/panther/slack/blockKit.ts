import { emojiFor } from "./emoji";
import type { MrkdwnNode } from "./mrkdwn";

// Block Kit as Slack sends it, typed loosely: apps send block shapes newer than this file, and
// anything unrecognized is skipped rather than trusted.
// https://docs.slack.dev/reference/block-kit/blocks

export interface SlackTextObject {
  readonly type: "mrkdwn" | "plain_text";
  readonly text: string;
  readonly emoji?: boolean;
}

export interface SlackRichTextStyle {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly strike?: boolean;
  readonly code?: boolean;
}

/** Any element inside a block: rich text runs and containers, context items, buttons, menus. */
export interface SlackElement {
  readonly type: string;
  readonly text?: string | SlackTextObject;
  /** Text styling on rich text runs, button emphasis, or a rich_text_list's kind. */
  readonly style?: SlackRichTextStyle | "primary" | "danger" | "bullet" | "ordered";
  readonly url?: string;
  readonly elements?: ReadonlyArray<SlackElement>;
  readonly indent?: number;
  readonly offset?: number;
  readonly user_id?: string;
  readonly channel_id?: string;
  readonly message_ts?: string;
  readonly usergroup_id?: string;
  readonly range?: string;
  readonly name?: string;
  readonly skin_tone?: number;
  readonly timestamp?: number;
  readonly format?: string;
  readonly fallback?: string;
  readonly value?: string;
  readonly icon_url?: string;
  readonly product_name?: string;
  readonly image_url?: string;
  readonly alt_text?: string;
  readonly placeholder?: SlackTextObject;
  readonly slack_file?: { readonly url?: string; readonly id?: string };
}

export interface SlackTableColumn {
  readonly align?: "left" | "center" | "right";
}

export interface SlackBlock {
  readonly type: string;
  readonly block_id?: string;
  /** A text object on most blocks; a plain string on `markdown` blocks. */
  readonly text?: SlackTextObject | string;
  readonly fields?: ReadonlyArray<SlackTextObject>;
  readonly accessory?: SlackElement;
  readonly elements?: ReadonlyArray<SlackElement>;
  readonly image_url?: string;
  readonly alt_text?: string;
  readonly title?: SlackTextObject;
  readonly title_url?: string;
  readonly thumbnail_url?: string;
  readonly slack_file?: { readonly url?: string; readonly id?: string };
  readonly rows?: ReadonlyArray<ReadonlyArray<SlackBlock>>;
  readonly column_settings?: ReadonlyArray<SlackTableColumn | null>;
}

/** Legacy attachments carry the same blocks as messages. */
export type SlackAttachmentBlock = SlackBlock;

/** An app's link to its own object (Slack's work objects), shown as an icon chip. */
export interface EntityNode {
  readonly type: "entity";
  readonly url: string;
  readonly label: string;
  readonly icon: string | null;
}

/** A link to one message in a conversation (rich text `message_mention`), shown like Slack's 💬 chip. */
export interface MessageLinkNode {
  readonly type: "messageLink";
  readonly channel: string;
  readonly ts: string;
  readonly url: string | null;
}

export type InlineNode = MrkdwnNode | EntityNode | MessageLinkNode;

export type TableAlign = "left" | "center" | "right" | null;

/** Block-level content shared by rich_text blocks, table blocks and Markdown. */
export type RichBlock =
  | { readonly type: "paragraph"; readonly children: ReadonlyArray<InlineNode> }
  | {
      readonly type: "heading";
      readonly level: number;
      readonly children: ReadonlyArray<InlineNode>;
    }
  | {
      readonly type: "list";
      readonly ordered: boolean;
      readonly start: number;
      readonly indent: number;
      readonly items: ReadonlyArray<ReadonlyArray<RichBlock>>;
    }
  | { readonly type: "quote"; readonly children: ReadonlyArray<RichBlock> }
  | { readonly type: "pre"; readonly text: string }
  | {
      readonly type: "table";
      readonly align: ReadonlyArray<TableAlign>;
      readonly header: boolean;
      readonly rows: ReadonlyArray<ReadonlyArray<ReadonlyArray<InlineNode>>>;
    }
  | { readonly type: "rule" };

export const textOf = (text: SlackTextObject | string | undefined) =>
  typeof text === "string" ? text : (text?.text ?? "");

const EMOJI_CODE = /:([a-z0-9_+'-]+(?:::skin-tone-[2-6])?):/g;

/** Plain text with `:shortcode:` emoji, the only markup Slack applies to plain_text. */
export function plainTextNodes(text: string): MrkdwnNode[] {
  const nodes: MrkdwnNode[] = [];
  let last = 0;
  for (const match of text.matchAll(EMOJI_CODE)) {
    if (match.index > last) nodes.push({ type: "text", text: text.slice(last, match.index) });
    nodes.push({ type: "emoji", name: match[1]!, glyph: emojiFor(match[1]!) ?? null });
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push({ type: "text", text: text.slice(last) });
  return nodes;
}

const pad2 = (value: number) => String(value).padStart(2, "0");

/** Slack's `{date}`-style tokens for date elements; unknown tokens stay as written. */
function formatSlackDate(timestamp: number, format: string, now = new Date()): string {
  const date = new Date(timestamp * 1000);
  const tokens: Readonly<Record<string, () => string>> = {
    date_num: () => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`,
    date: () => date.toLocaleDateString(undefined, { dateStyle: "long" }),
    date_short: () => date.toLocaleDateString(undefined, { dateStyle: "medium" }),
    date_long: () => date.toLocaleDateString(undefined, { dateStyle: "full" }),
    date_pretty: () => date.toLocaleDateString(undefined, { dateStyle: "long" }),
    date_short_pretty: () => date.toLocaleDateString(undefined, { dateStyle: "medium" }),
    date_long_pretty: () => date.toLocaleDateString(undefined, { dateStyle: "full" }),
    time: () => date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }),
    time_secs: () => date.toLocaleTimeString(undefined, { timeStyle: "medium" }),
    ago: () => {
      const minutes = Math.round((now.getTime() - date.getTime()) / 60_000);
      if (Math.abs(minutes) < 60)
        return `${Math.abs(minutes)} minutes ${minutes < 0 ? "from now" : "ago"}`;
      const hours = Math.round(minutes / 60);
      if (Math.abs(hours) < 24) return `${Math.abs(hours)} hours ${hours < 0 ? "from now" : "ago"}`;
      const days = Math.round(hours / 24);
      return `${Math.abs(days)} days ${days < 0 ? "from now" : "ago"}`;
    },
  };
  return format.replace(/\{(\w+)\}/g, (whole, token: string) => tokens[token]?.() ?? whole);
}

const richStyle = (element: SlackElement): SlackRichTextStyle =>
  typeof element.style === "object" ? element.style : {};

function styled(node: MrkdwnNode, style: SlackRichTextStyle): MrkdwnNode {
  let result = node;
  if (style.strike) result = { type: "strike", children: [result] };
  if (style.italic) result = { type: "italic", children: [result] };
  if (style.bold) result = { type: "bold", children: [result] };
  return result;
}

function richInline(element: SlackElement): InlineNode | null {
  const style = richStyle(element);
  switch (element.type) {
    case "text": {
      const text = textOf(element.text);
      if (text === "") return null;
      return styled(style.code ? { type: "code", text } : { type: "text", text }, style);
    }
    case "link": {
      if (element.url === undefined) return null;
      const label = textOf(element.text) || null;
      return styled(
        /^(?:https?:|mailto:)/i.test(element.url)
          ? { type: "link", url: element.url, label }
          : { type: "text", text: label ?? element.url },
        style,
      );
    }
    case "user":
      return element.user_id
        ? styled({ type: "user", id: element.user_id, label: null }, style)
        : null;
    case "channel":
      return element.channel_id
        ? styled({ type: "channel", id: element.channel_id, label: null }, style)
        : null;
    case "usergroup":
      return element.usergroup_id
        ? { type: "usergroup", id: element.usergroup_id, label: null }
        : null;
    case "broadcast":
      return { type: "broadcast", name: element.range ?? "here" };
    case "emoji": {
      if (element.name === undefined) return null;
      const name =
        element.skin_tone !== undefined && element.skin_tone > 1
          ? `${element.name}::skin-tone-${element.skin_tone}`
          : element.name;
      return { type: "emoji", name, glyph: emojiFor(name) ?? null };
    }
    case "date":
      return {
        type: "text",
        text:
          element.timestamp === undefined
            ? (element.fallback ?? "")
            : formatSlackDate(element.timestamp, element.format ?? "{date_short} {time}"),
      };
    case "color":
      return element.value ? { type: "code", text: element.value } : null;
    case "message_mention":
      return element.channel_id && element.message_ts
        ? {
            type: "messageLink",
            channel: element.channel_id,
            ts: element.message_ts,
            url: element.url ?? null,
          }
        : null;
    case "attachment_mention":
      return element.url
        ? {
            type: "entity",
            url: element.url,
            label: textOf(element.text) || element.url,
            icon: element.icon_url ?? null,
          }
        : null;
    default:
      return textOf(element.text) ? { type: "text", text: textOf(element.text) } : null;
  }
}

/** Drops the newlines Slack leaves at the edges of a section, which the block layout replaces. */
function trimEdges(nodes: ReadonlyArray<InlineNode>): InlineNode[] {
  const result = [...nodes];
  const first = result[0];
  if (first?.type === "text") result[0] = { type: "text", text: first.text.replace(/^\n+/, "") };
  const last = result.at(-1);
  if (last?.type === "text") {
    result[result.length - 1] = { type: "text", text: last.text.replace(/\n+$/, "") };
  }
  return result.filter((node) => node.type !== "text" || node.text !== "");
}

function richInlineNodes(elements: ReadonlyArray<SlackElement> | undefined): InlineNode[] {
  return (elements ?? []).flatMap((element) => {
    const node = richInline(element);
    return node === null ? [] : [node];
  });
}

const paragraph = (elements: ReadonlyArray<SlackElement> | undefined): RichBlock[] => {
  const children = trimEdges(richInlineNodes(elements));
  return children.length === 0 ? [] : [{ type: "paragraph", children }];
};

/** A rich_text block's sections, lists, quotes and code as block content. */
export function richTextBlocks(elements: ReadonlyArray<SlackElement> | undefined): RichBlock[] {
  return (elements ?? []).flatMap((element): RichBlock[] => {
    switch (element.type) {
      case "rich_text_section":
        return paragraph(element.elements);
      case "rich_text_list":
        return [
          {
            type: "list",
            ordered: element.style === "ordered",
            start: (element.offset ?? 0) + 1,
            indent: element.indent ?? 0,
            items: (element.elements ?? []).map((item) => paragraph(item.elements)),
          },
        ];
      case "rich_text_quote": {
        const children = paragraph(element.elements);
        return children.length === 0 ? [] : [{ type: "quote", children }];
      }
      case "rich_text_preformatted":
        return [
          {
            type: "pre",
            text: (element.elements ?? [])
              .map((run) => textOf(run.text) || run.url || "")
              .join("")
              .replace(/^\n+|\n+$/g, ""),
          },
        ];
      default:
        return [];
    }
  });
}

function cellNodes(cell: SlackBlock): InlineNode[] {
  if (cell.type === "rich_text") {
    return richTextBlocks(cell.elements).flatMap((block, index) => {
      const separator: InlineNode[] = index > 0 ? [{ type: "text", text: "\n" }] : [];
      if (block.type === "paragraph") return [...separator, ...block.children];
      if (block.type === "pre") return [...separator, { type: "code", text: block.text }];
      return separator;
    });
  }
  const text = textOf(cell.text);
  return text === "" ? [] : plainTextNodes(text);
}

/** Slack's table block: rows of rich_text or raw_text cells, alignment per column. */
export function tableBlock(block: SlackBlock): RichBlock {
  const rows = (block.rows ?? []).map((row) => row.map(cellNodes));
  const columns = Math.max(0, ...rows.map((row) => row.length));
  return {
    type: "table",
    header: false,
    align: Array.from(
      { length: columns },
      (_, index) => block.column_settings?.[index]?.align ?? null,
    ),
    rows,
  };
}

const RENDERED_BLOCKS = new Set([
  "section",
  "header",
  "context",
  "divider",
  "image",
  "actions",
  "rich_text",
  "markdown",
  "table",
  "video",
]);

/** Whether Panther can draw these blocks; otherwise the message's fallback `text` shows instead. */
export function hasRenderableBlocks(blocks: ReadonlyArray<SlackBlock> | undefined): boolean {
  return (blocks ?? []).some((block) => RENDERED_BLOCKS.has(block.type));
}

const escapeMrkdwn = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function inlineToMrkdwn(element: SlackElement): string {
  const style = richStyle(element);
  const wrap = (text: string) => {
    let result = style.code ? `\`${text}\`` : text;
    if (style.strike) result = `~${result}~`;
    if (style.italic) result = `_${result}_`;
    if (style.bold) result = `*${result}*`;
    return result;
  };
  switch (element.type) {
    case "text":
      return textOf(element.text) === "" ? "" : wrap(escapeMrkdwn(textOf(element.text)));
    case "link":
    case "attachment_mention":
      return element.url
        ? `<${element.url}${textOf(element.text) ? `|${escapeMrkdwn(textOf(element.text))}` : ""}>`
        : "";
    case "user":
      return `<@${element.user_id ?? ""}>`;
    case "channel":
      return `<#${element.channel_id ?? ""}>`;
    case "usergroup":
      return `<!subteam^${element.usergroup_id ?? ""}>`;
    case "broadcast":
      return `<!${element.range ?? "here"}>`;
    case "emoji":
      return element.name ? `:${element.name}:` : "";
    case "date":
      return element.timestamp === undefined
        ? (element.fallback ?? "")
        : formatSlackDate(element.timestamp, element.format ?? "{date_short} {time}");
    default:
      return escapeMrkdwn(textOf(element.text));
  }
}

const inlinesToMrkdwn = (elements: ReadonlyArray<SlackElement> | undefined) =>
  (elements ?? []).map(inlineToMrkdwn).join("");

function richTextToMrkdwn(elements: ReadonlyArray<SlackElement> | undefined): string {
  return (elements ?? [])
    .map((element) => {
      switch (element.type) {
        case "rich_text_section":
          return inlinesToMrkdwn(element.elements).replace(/^\n+|\n+$/g, "");
        case "rich_text_list":
          return (element.elements ?? [])
            .map((item, index) => {
              const marker =
                element.style === "ordered" ? `${(element.offset ?? 0) + index + 1}.` : "•";
              return `${"  ".repeat(element.indent ?? 0)}${marker} ${inlinesToMrkdwn(item.elements)}`;
            })
            .join("\n");
        case "rich_text_quote":
          return inlinesToMrkdwn(element.elements)
            .split("\n")
            .map((line) => `&gt; ${line}`)
            .join("\n");
        case "rich_text_preformatted":
          return `\`\`\`${(element.elements ?? []).map((run) => textOf(run.text) || run.url || "").join("")}\`\`\``;
        default:
          return "";
      }
    })
    .filter(Boolean)
    .join("\n");
}

/** Blocks as mrkdwn text, for agent prompts and mention detection. */
export function blocksToMrkdwn(blocks: ReadonlyArray<SlackBlock> | undefined): string[] {
  return (blocks ?? []).flatMap((block): string[] => {
    switch (block.type) {
      case "section":
        return [textOf(block.text), ...(block.fields ?? []).map((field) => field.text)].filter(
          Boolean,
        );
      case "header":
        return textOf(block.text) ? [`*${textOf(block.text)}*`] : [];
      case "context": {
        const text = (block.elements ?? [])
          .map((element) => textOf(element.text))
          .filter(Boolean)
          .join("  ");
        return text ? [text] : [];
      }
      case "rich_text": {
        const text = richTextToMrkdwn(block.elements);
        return text ? [text] : [];
      }
      case "markdown":
        return textOf(block.text) ? [textOf(block.text)] : [];
      case "table":
        return [
          (block.rows ?? [])
            .map((row) =>
              row
                .map((cell) =>
                  cell.type === "rich_text"
                    ? richTextToMrkdwn(cell.elements)
                    : escapeMrkdwn(textOf(cell.text)),
                )
                .join(" | "),
            )
            .join("\n"),
        ];
      default:
        return [];
    }
  });
}

export interface CardField {
  readonly label: string;
  /** mrkdwn */
  readonly value: string;
}

const FIELD_LABEL_ON_OWN_LINE = /^\*([^*\n]+?)\*\s*\n([\s\S]*)$/;
const FIELD_LABEL_INLINE = /^\*([^*\n]+?)\*\s+(\S[\s\S]*)$/;

/** Splits a `*Label:*\nvalue` section field into its label and value. */
export function fieldParts(text: string): CardField {
  const match = FIELD_LABEL_ON_OWN_LINE.exec(text) ?? FIELD_LABEL_INLINE.exec(text);
  if (match === null) return { label: "", value: text };
  return { label: match[1]!.trim().replace(/:$/, ""), value: match[2]!.trim() };
}

export interface UnfurlCard {
  readonly url: string | null;
  /** mrkdwn */
  readonly title: string | null;
  /** mrkdwn lines under the title. */
  readonly subtitle: ReadonlyArray<string>;
  readonly fields: ReadonlyArray<CardField>;
  readonly actions: ReadonlyArray<SlackElement>;
  /** Blocks the card layout doesn't place itself, drawn under the fields. */
  readonly rest: ReadonlyArray<SlackBlock>;
  readonly icon: string | null;
  readonly source: string | null;
}

function findEntityMention(
  elements: ReadonlyArray<SlackElement> | undefined,
  url: string,
): SlackElement | undefined {
  for (const element of elements ?? []) {
    if (element.type === "attachment_mention" && element.url === url) return element;
    const nested = findEntityMention(element.elements, url);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

/**
 * An app unfurl's blocks arranged like Slack's work object card: the first section's first line is
 * the title and the rest its subtitle, section fields become the label/value grid, and action
 * buttons sit in the footer.
 */
export function unfurlCard(
  attachment: {
    readonly blocks?: ReadonlyArray<SlackBlock>;
    readonly from_url?: string;
    readonly app_unfurl_url?: string;
    readonly original_url?: string;
    readonly title?: string;
    readonly service_name?: string;
    readonly service_icon?: string;
  },
  messageBlocks: ReadonlyArray<SlackBlock> | undefined,
): UnfurlCard | null {
  const blocks = attachment.blocks ?? [];
  if (blocks.length === 0) return null;
  const url = attachment.app_unfurl_url ?? attachment.from_url ?? attachment.original_url ?? null;
  let title: string | null = null;
  let subtitle: string[] = [];
  let icon: string | null = null;
  const fields: CardField[] = [];
  const actions: SlackElement[] = [];
  const rest: SlackBlock[] = [];
  for (const block of blocks) {
    if (block.type === "header" && title === null) {
      title = textOf(block.text);
    } else if (block.type === "section" && (block.text !== undefined || block.fields)) {
      const lines = textOf(block.text)
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      if (title === null && lines.length > 0) {
        title = lines[0]!.replace(/^\*(.+)\*$/, "$1");
        subtitle = lines.slice(1);
        if (block.accessory?.type === "image") icon = block.accessory.image_url ?? null;
      } else if (lines.length > 0) {
        rest.push({ ...block, fields: [] });
      }
      fields.push(...(block.fields ?? []).map((field) => fieldParts(field.text)));
    } else if (block.type === "actions") {
      actions.push(...(block.elements ?? []));
    } else {
      rest.push(block);
    }
  }
  const mention =
    url === null
      ? undefined
      : (messageBlocks ?? [])
          .map((block) => findEntityMention(block.elements, url))
          .find((found) => found !== undefined);
  return {
    url,
    title: title ?? attachment.title ?? null,
    subtitle,
    fields,
    actions,
    rest,
    icon: mention?.icon_url ?? icon ?? attachment.service_icon ?? null,
    source: mention?.product_name ?? attachment.service_name ?? null,
  };
}
