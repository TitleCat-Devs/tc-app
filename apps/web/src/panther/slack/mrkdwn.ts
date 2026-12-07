import { emojiFor } from "./emoji";

// Slack mrkdwn as a node tree. Rendering walks the tree into React elements, so message text is
// never parsed as HTML.
export type MrkdwnNode =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "bold" | "italic" | "strike"; readonly children: ReadonlyArray<MrkdwnNode> }
  | { readonly type: "code" | "pre"; readonly text: string }
  | { readonly type: "quote"; readonly children: ReadonlyArray<MrkdwnNode> }
  | { readonly type: "link"; readonly url: string; readonly label: string | null }
  | { readonly type: "user"; readonly id: string; readonly label: string | null }
  | { readonly type: "channel"; readonly id: string; readonly label: string | null }
  | { readonly type: "usergroup"; readonly id: string; readonly label: string | null }
  | { readonly type: "broadcast"; readonly name: string }
  | { readonly type: "emoji"; readonly name: string; readonly glyph: string | null };

const ENTITIES: Readonly<Record<string, string>> = { "&amp;": "&", "&lt;": "<", "&gt;": ">" };

export const decodeEntities = (text: string) =>
  text.replace(/&(?:amp|lt|gt);/g, (entity) => ENTITIES[entity] ?? entity);

/** Only web and mail links become anchors; anything else stays text. */
export const isSafeUrl = (url: string) => /^(?:https?:|mailto:)/i.test(url);

export const escapeMrkdwn = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A `<...>` token: a link, mention, channel, group, broadcast or date. */
export function angleToken(body: string): MrkdwnNode {
  const pipe = body.indexOf("|");
  const target = pipe === -1 ? body : body.slice(0, pipe);
  const label = pipe === -1 ? null : decodeEntities(body.slice(pipe + 1)) || null;
  if (target.startsWith("@")) return { type: "user", id: target.slice(1), label };
  if (target.startsWith("#")) return { type: "channel", id: target.slice(1), label };
  if (target.startsWith("!subteam^")) {
    return { type: "usergroup", id: target.slice("!subteam^".length), label };
  }
  if (target.startsWith("!date^")) return { type: "text", text: label ?? "" };
  if (target.startsWith("!")) {
    return label === null
      ? { type: "broadcast", name: target.slice(1) }
      : { type: "text", text: label };
  }
  const url = decodeEntities(target);
  if (!isSafeUrl(url)) return { type: "text", text: label ?? url };
  return { type: "link", url, label };
}

const FORMAT: Readonly<Record<string, "bold" | "italic" | "strike">> = {
  "*": "bold",
  _: "italic",
  "~": "strike",
};

const WORD = /[\p{L}\p{N}]/u;
export const isWordChar = (char: string | undefined) => char !== undefined && WORD.test(char);
export const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);

const ANGLE = /^<([^<>\n]+)>/;
const INLINE_CODE = /^`([^`\n]+)`/;
/** A `:shortcode:` at the start of the input. */
export const EMOJI = /^:([a-z0-9_+'-]+(?:::skin-tone-[2-6])?):/;
/** Every `:shortcode:` in a text, for `matchAll`. */
export const EMOJI_SHORTCODES = /:([a-z0-9_+'-]+(?:::skin-tone-[2-6])?):/g;

/** End index of an atomic token (angle link or inline code) starting at `index`, if any. */
function atomicEnd(source: string, index: number) {
  const rest = source.slice(index);
  const match = ANGLE.exec(rest) ?? INLINE_CODE.exec(rest);
  return match === null ? -1 : index + match[0].length;
}

function closingIndex(source: string, open: number, marker: string) {
  if (isWordChar(source[open - 1]) || isSpace(source[open + 1])) return -1;
  for (let index = open + 1; index < source.length; index++) {
    const char = source[index];
    if (char === "\n") return -1;
    const skip = atomicEnd(source, index);
    if (skip !== -1) {
      index = skip - 1;
      continue;
    }
    if (
      char === marker &&
      index > open + 1 &&
      !isSpace(source[index - 1]) &&
      !isWordChar(source[index + 1])
    ) {
      return index;
    }
  }
  return -1;
}

function parseInline(source: string): MrkdwnNode[] {
  const nodes: MrkdwnNode[] = [];
  let text = "";
  const flush = () => {
    if (text !== "") nodes.push({ type: "text", text: decodeEntities(text) });
    text = "";
  };
  for (let index = 0; index < source.length; index++) {
    const char = source[index]!;
    const rest = source.slice(index);
    const angle = char === "<" ? ANGLE.exec(rest) : null;
    if (angle !== null) {
      flush();
      nodes.push(angleToken(angle[1]!));
      index += angle[0].length - 1;
      continue;
    }
    const code = char === "`" ? INLINE_CODE.exec(rest) : null;
    if (code !== null) {
      flush();
      nodes.push({ type: "code", text: decodeEntities(code[1]!) });
      index += code[0].length - 1;
      continue;
    }
    const format = FORMAT[char];
    if (format !== undefined) {
      const close = closingIndex(source, index, char);
      if (close !== -1) {
        flush();
        nodes.push({ type: format, children: parseInline(source.slice(index + 1, close)) });
        index = close;
        continue;
      }
    }
    const emoji = char === ":" ? EMOJI.exec(rest) : null;
    // Like Slack, `:15:` inside `08:15:06` stays text: a shortcode can't touch a word on either side.
    if (
      emoji !== null &&
      !isWordChar(source[index - 1]) &&
      !isWordChar(source[index + emoji[0].length])
    ) {
      flush();
      nodes.push({ type: "emoji", name: emoji[1]!, glyph: emojiFor(emoji[1]!) ?? null });
      index += emoji[0].length - 1;
      continue;
    }
    text += char;
  }
  flush();
  return nodes;
}

const QUOTE_LINE = /^(?:&gt;|>) ?/;

function parseBlocks(source: string): MrkdwnNode[] {
  const nodes: MrkdwnNode[] = [];
  const lines = source.split("\n");
  let index = 0;
  while (index < lines.length) {
    const quoted = QUOTE_LINE.test(lines[index]!);
    const group: string[] = [];
    while (index < lines.length && QUOTE_LINE.test(lines[index]!) === quoted) {
      group.push(quoted ? lines[index]!.replace(QUOTE_LINE, "") : lines[index]!);
      index++;
    }
    const children = parseInline(group.join("\n"));
    if (quoted) nodes.push({ type: "quote", children });
    else nodes.push(...children);
  }
  return nodes;
}

function mergeText(nodes: ReadonlyArray<MrkdwnNode>): MrkdwnNode[] {
  const merged: MrkdwnNode[] = [];
  for (const node of nodes) {
    const last = merged.at(-1);
    if (node.type === "text" && last?.type === "text") {
      merged[merged.length - 1] = { type: "text", text: last.text + node.text };
    } else if (node.type !== "text" || node.text !== "") {
      merged.push(node);
    }
  }
  return merged;
}

const FENCE = /```([\s\S]*?)```/g;

/** Quote and code blocks render as block elements, so the line breaks around them are dropped. */
export function parseMrkdwn(source: string): ReadonlyArray<MrkdwnNode> {
  const nodes: MrkdwnNode[] = [];
  let last = 0;
  const pushText = (end: number) => {
    let segment = source.slice(last, end);
    if (last > 0) segment = segment.replace(/^\n/, "");
    if (end < source.length) segment = segment.replace(/\n$/, "");
    if (segment !== "") nodes.push(...parseBlocks(segment));
  };
  for (const match of source.matchAll(FENCE)) {
    pushText(match.index);
    nodes.push({ type: "pre", text: decodeEntities(match[1]!.replace(/^\n|\n$/g, "")) });
    last = match.index + match[0].length;
  }
  pushText(source.length);
  return mergeText(nodes);
}

export interface MentionNames {
  readonly user: (id: string) => string | undefined;
  readonly channel: (id: string) => string | undefined;
}

/** Text for prompts, previews and notifications: names resolved, formatting markers dropped. */
export function mrkdwnToPlainText(nodes: ReadonlyArray<MrkdwnNode>, names: MentionNames): string {
  return nodes
    .map((node): string => {
      switch (node.type) {
        case "text":
          return node.text;
        case "bold":
        case "italic":
        case "strike":
          return mrkdwnToPlainText(node.children, names);
        case "code":
          return `\`${node.text}\``;
        case "pre":
          return `\n\`\`\`\n${node.text}\n\`\`\`\n`;
        case "quote":
          return mrkdwnToPlainText(node.children, names)
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n");
        case "link":
          return node.label === null || node.label === node.url
            ? node.url
            : `${node.label} (${node.url})`;
        case "user":
          return `@${names.user(node.id) ?? node.label ?? node.id}`;
        case "channel":
          return `#${names.channel(node.id) ?? node.label ?? node.id}`;
        case "usergroup":
          return node.label ?? `@${node.id}`;
        case "broadcast":
          return `@${node.name}`;
        case "emoji":
          return emojiFor(node.name) ?? `:${node.name}:`;
      }
    })
    .join("");
}

/** Whether the text mentions the user directly or through @here/@channel/@everyone. */
export function mentionsUser(nodes: ReadonlyArray<MrkdwnNode>, userId: string): boolean {
  return nodes.some((node) => {
    if (node.type === "user") return node.id === userId;
    if (node.type === "broadcast") return true;
    if (node.type === "bold" || node.type === "italic" || node.type === "strike") {
      return mentionsUser(node.children, userId);
    }
    if (node.type === "quote") return mentionsUser(node.children, userId);
    return false;
  });
}
