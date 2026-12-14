import type { GmailMessage, GmailMessagePart } from "./gmailApi";

export function base64UrlToBytes(data: string): Uint8Array {
  const base64 = data.replaceAll("-", "+").replaceAll("_", "/").replace(/\s+/g, "");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Gmail returns base64url; data: URLs and MIME bodies need standard base64. */
export function base64UrlToBase64(data: string): string {
  const base64 = data.replaceAll("-", "+").replaceAll("_", "/");
  return base64 + "=".repeat((4 - (base64.length % 4)) % 4);
}

export function decodeBytes(bytes: Uint8Array, charset: string | undefined): string {
  const label = (charset ?? "utf-8").trim().toLowerCase();
  try {
    return new TextDecoder(label === "us-ascii" ? "utf-8" : label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export function getHeader(
  part: Pick<GmailMessagePart, "headers"> | undefined,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  return part?.headers?.find((header) => header.name.toLowerCase() === lower)?.value;
}

/** Match only unambiguous original headers, without decoding an encoded word into an ID. */
export function gmailIdentity(message: GmailMessage) {
  const headers = message.payload?.headers;
  const unique = (name: string) => {
    const matches = headers?.filter((header) => header.name.toLowerCase() === name);
    return matches?.length === 1 ? matches[0]!.value : undefined;
  };
  return {
    labelIds: message.labelIds ?? [],
    messageId: unique("message-id")?.replace(/^[ \t]+|[ \t]+$/g, ""),
    references: unique("references")?.trim(),
  };
}

/** Splits `type/subtype; key=value; key="quoted value"` into its type and lowercased params. */
function parseHeaderParams(value: string | undefined): {
  readonly value: string;
  readonly params: ReadonlyMap<string, string>;
} {
  const params = new Map<string, string>();
  if (!value) return { value: "", params };
  const [head = "", ...rest] = value.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  for (const segment of rest) {
    const separator = segment.indexOf("=");
    if (separator < 0) continue;
    const key = segment.slice(0, separator).trim().toLowerCase();
    let raw = segment.slice(separator + 1).trim();
    if (raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1).replace(/\\(.)/g, "$1");
    params.set(key, raw);
  }
  return { value: head.trim().toLowerCase(), params };
}

const ENCODED_WORD = /=\?([^?]+)\?([bq])\?([^?]*)\?=/gi;

/** Decodes RFC 2047 encoded words; Gmail usually decodes headers already, but not always. */
export function decodeEncodedWords(value: string): string {
  return value
    .replace(/(=\?[^?]+\?[bq]\?[^?]*\?=)\s+(?==\?[^?]+\?[bq]\?)/gi, "$1")
    .replace(ENCODED_WORD, (match, charset: string, encoding: string, text: string) => {
      try {
        if (encoding.toLowerCase() === "b") {
          return decodeBytes(base64UrlToBytes(text), charset.split("*")[0]);
        }
        const bytes: number[] = [];
        const source = text.replaceAll("_", " ");
        for (let index = 0; index < source.length; index++) {
          const char = source[index]!;
          if (char === "=" && /^[0-9a-f]{2}$/i.test(source.slice(index + 1, index + 3))) {
            bytes.push(Number.parseInt(source.slice(index + 1, index + 3), 16));
            index += 2;
          } else {
            bytes.push(char.charCodeAt(0));
          }
        }
        return decodeBytes(Uint8Array.from(bytes), charset.split("*")[0]);
      } catch {
        return match;
      }
    });
}

export interface MailAddress {
  readonly name: string;
  readonly email: string;
}

/** Parses an address list header (`"Doe, Jane" <jane@x.com>, bob@y.com`) into addresses. */
export function parseAddressList(value: string | undefined): MailAddress[] {
  if (!value) return [];
  return splitAddressList(value)
    .map(parseAddress)
    .filter((address) => address !== null);
}

/** Preserve unfinished entries so a draft cannot silently lose a recipient. */
export function splitAddressList(value: string) {
  const addresses: string[] = [];
  let current = "";
  let quoted = false;
  let angle = false;
  const push = () => {
    addresses.push(current);
    current = "";
  };
  for (let index = 0; index < value.length; index++) {
    const char = value[index]!;
    if (char === "\\" && quoted) {
      current += char + (value[index + 1] ?? "");
      index++;
      continue;
    }
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === "<") angle = true;
    else if (!quoted && char === ">") angle = false;
    else if (!quoted && !angle && (char === "," || char === ";")) {
      push();
      continue;
    }
    current += char;
  }
  push();
  return addresses;
}

export function parseAddress(raw: string): MailAddress | null {
  const value = raw
    .replace(/\r?\n[ \t]+/g, " ")
    .trim()
    .replace(/^[^:<"]*:\s*/, "");
  if (!value) return null;
  const angle = /^(.*)<([^>]*)>\s*$/.exec(value);
  if (angle) {
    const name = decodeEncodedWords(
      angle[1]!
        .trim()
        .replace(/^"(.*)"$/, "$1")
        .replace(/\\(.)/g, "$1"),
    );
    return { name, email: angle[2]!.trim() };
  }
  const email = value.replace(/\s*\(.*\)\s*$/, "").trim();
  return email.includes("@") ? { name: "", email } : null;
}

export function formatAddress(address: MailAddress): string {
  if (!address.name) return address.email;
  const name = /[",.;:<>@()[\]\\]/.test(address.name)
    ? `"${address.name.replace(/(["\\])/g, "\\$1")}"`
    : address.name;
  return `${name} <${address.email}>`;
}

export function displayName(address: MailAddress): string {
  return address.name || address.email;
}

export interface MailAttachment {
  readonly partId: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
  readonly attachmentId?: string;
  readonly data?: string;
  readonly contentId?: string;
  readonly inline: boolean;
}

interface PendingBody {
  readonly mimeType: "text/plain" | "text/html";
  readonly attachmentId: string;
  readonly size?: number;
  readonly charset: string | undefined;
}

interface MessageContent {
  readonly text: string | null;
  readonly html: string | null;
  readonly attachments: readonly MailAttachment[];
  /** Text parts too large for Gmail to inline; fetch them through the attachments endpoint. */
  readonly pendingBodies: readonly PendingBody[];
  readonly pendingPayload?: GmailMessagePart;
}

interface Collected {
  text: string | null;
  html: string | null;
  readonly attachments: MailAttachment[];
  readonly pendingBodies: PendingBody[];
}

function join(left: string | null, right: string | null, separator: string) {
  if (left === null) return right;
  if (right === null) return left;
  return left + separator + right;
}

function collect(part: GmailMessagePart, into: Collected, bodies?: ReadonlyMap<string, string>) {
  const mimeType = (part.mimeType ?? "text/plain").toLowerCase();
  if (mimeType.startsWith("multipart/") || (mimeType === "message/rfc822" && !part.filename)) {
    const children = part.parts ?? [];
    if (mimeType === "multipart/alternative") {
      for (const child of children) {
        const alternative: Collected = {
          text: null,
          html: null,
          attachments: into.attachments,
          pendingBodies: into.pendingBodies,
        };
        collect(child, alternative, bodies);
        into.text ??= alternative.text;
        into.html ??= alternative.html;
      }
      return;
    }
    for (const child of children) collect(child, into, bodies);
    return;
  }

  const disposition = parseHeaderParams(getHeader(part, "Content-Disposition"));
  const contentType = parseHeaderParams(getHeader(part, "Content-Type"));
  const contentId = getHeader(part, "Content-ID")?.trim().replace(/^<|>$/g, "");
  const filename = decodeEncodedWords(
    part.filename || disposition.params.get("filename") || contentType.params.get("name") || "",
  );
  const isText = mimeType === "text/plain" || mimeType === "text/html";
  if (!isText || filename || disposition.value === "attachment") {
    into.attachments.push({
      partId: part.partId ?? "",
      filename: filename || contentId || "attachment",
      mimeType,
      size: part.body?.size ?? 0,
      ...(part.body?.attachmentId ? { attachmentId: part.body.attachmentId } : {}),
      ...(part.body?.data ? { data: part.body.data } : {}),
      ...(contentId ? { contentId } : {}),
      inline: disposition.value !== "attachment" && contentId !== undefined,
    });
    return;
  }
  const charset = contentType.params.get("charset");
  const data =
    part.body?.attachmentId && !part.body.data
      ? bodies?.get(part.body.attachmentId)
      : part.body?.data;
  if (part.body?.attachmentId && data === undefined) {
    into.pendingBodies.push({
      mimeType,
      attachmentId: part.body.attachmentId,
      charset,
      ...(part.body.size === undefined ? {} : { size: part.body.size }),
    });
    return;
  }
  if (data === undefined) return;
  const decoded = decodeBytes(base64UrlToBytes(data), charset);
  if (mimeType === "text/html") into.html = join(into.html, decoded, "<hr>");
  else into.text = join(into.text, decoded, "\n\n");
}

export function extractMessageContent(
  payload: GmailMessagePart | undefined,
  bodies?: ReadonlyMap<string, string>,
): MessageContent {
  const collected: Collected = { text: null, html: null, attachments: [], pendingBodies: [] };
  if (payload) {
    collect(payload, collected, bodies);
    // Reassemble deferred text in its original MIME order, including multipart alternatives.
    if (collected.pendingBodies.length) return { ...collected, pendingPayload: payload };
  }
  return collected;
}

export interface ParsedMessage {
  readonly id: string;
  readonly threadId: string;
  readonly labelIds: readonly string[];
  readonly snippet: string;
  readonly date: Date;
  readonly from: MailAddress | null;
  readonly to: readonly MailAddress[];
  readonly cc: readonly MailAddress[];
  readonly bcc: readonly MailAddress[];
  readonly replyTo: readonly MailAddress[];
  readonly subject: string;
  readonly messageId: string | undefined;
  readonly inReplyTo: string | undefined;
  readonly references: string | undefined;
  readonly content: MessageContent;
}

export function parseMessage(message: GmailMessage): ParsedMessage {
  const payload = message.payload;
  // Split raw headers first so a comma in an encoded name cannot introduce another recipient.
  const addresses = (name: string) => parseAddressList(getHeader(payload, name));
  const decodedHeader = (name: string) => {
    const value = getHeader(payload, name);
    return value === undefined ? undefined : decodeEncodedWords(value);
  };
  const internal = Number(message.internalDate);
  const date = Number.isFinite(internal) && internal > 0 ? new Date(internal) : new Date(0);
  return {
    id: message.id,
    threadId: message.threadId,
    ...gmailIdentity(message),
    snippet: decodeHtmlEntities(message.snippet ?? ""),
    date,
    from: addresses("From")[0] ?? null,
    to: addresses("To"),
    cc: addresses("Cc"),
    bcc: addresses("Bcc"),
    replyTo: addresses("Reply-To"),
    subject: decodedHeader("Subject") ?? "",
    inReplyTo: decodedHeader("In-Reply-To")?.trim(),
    content: extractMessageContent(payload),
  };
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Gmail snippets arrive HTML-escaped (`&#39;`, `&amp;`). */
export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    }
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

const ATTRIBUTION = /^(on\b.*|am\b.*|le\b.*|el\b.*)(wrote|schrieb|a écrit|escribió)\s*:\s*$/i;

/**
 * Separates the trailing quoted reply (`> ` lines, its "On … wrote:" attribution, or an Outlook
 * "Original Message" block) from the new text, so the reader can fold it like Gmail does.
 */
export function splitQuotedText(text: string): {
  readonly body: string;
  readonly quoted: string | null;
} {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let start = lines.length;
  let sawQuote = false;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!.trim();
    if (line === "" || line.startsWith(">")) {
      start = index;
      if (line.startsWith(">")) sawQuote = true;
    } else {
      break;
    }
  }
  if (sawQuote) {
    let attribution = start - 1;
    while (attribution >= 0 && lines[attribution]!.trim() === "") attribution--;
    if (attribution >= 0) {
      const single = lines[attribution]!.trim();
      const double = attribution > 0 ? `${lines[attribution - 1]!.trim()} ${single}` : single;
      if (ATTRIBUTION.test(single)) start = attribution;
      else if (ATTRIBUTION.test(double)) start = attribution - 1;
    }
  } else {
    const separator = lines.findIndex((line) =>
      /^\s*-{2,}\s*original message\s*-{2,}\s*$/i.test(line),
    );
    if (separator < 0) return { body: text.trimEnd(), quoted: null };
    start = separator;
  }
  const body = lines.slice(0, start).join("\n").trimEnd();
  const quoted = lines.slice(start).join("\n").trim();
  if (!body) return { body: text.trimEnd(), quoted: null };
  return { body, quoted: quoted || null };
}
