import { draftBody, inlinePhotoIds } from "./mailBody";
import {
  bytesToBase64,
  bytesToBase64Url,
  formatAddress,
  type MailAddress,
  type ParsedMessage,
} from "./mime";

const encoder = new TextEncoder();

function isPrintableAscii(value: string) {
  return /^[\x20-\x7e]*$/.test(value);
}

/** RFC 2047 B-encoding, split on code points so each encoded word stays under 76 characters. */
export function encodeHeaderText(value: string): string {
  if (isPrintableAscii(value)) return value;
  const words: string[] = [];
  let chunk = "";
  for (const char of value) {
    if (encoder.encode(chunk + char).length > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  if (chunk) words.push(chunk);
  return words.map((word) => `=?UTF-8?B?${bytesToBase64(encoder.encode(word))}?=`).join("\r\n ");
}

function encodeAddress(address: MailAddress): string {
  if (/[\r\n]/.test(address.email)) throw new Error("Check the recipient address.");
  if (!address.name || isPrintableAscii(address.name)) return formatAddress(address);
  return `${encodeHeaderText(address.name)} <${address.email}>`;
}

function encodeAddressList(addresses: readonly MailAddress[]) {
  return addresses.map(encodeAddress).join(",\r\n ");
}

function wrapBase64(bytes: Uint8Array) {
  return (bytesToBase64(bytes).match(/.{1,76}/g) ?? []).join("\r\n");
}

function quoteParam(value: string) {
  return `"${value.replace(/(["\\])/g, "\\$1").replace(/[\r\n]/g, " ")}"`;
}

const PHOTO_ID = /^[a-z\d_.+-]+(?:@[a-z\d.-]+)?$/i;
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];

function attachmentHeaders(attachment: OutgoingAttachment) {
  const { contentId } = attachment;
  const mimeType = /^[\w.+-]+\/[\w.+-]+$/.test(attachment.mimeType)
    ? attachment.mimeType
    : "application/octet-stream";
  if (contentId && (!PHOTO_ID.test(contentId) || !PHOTO_TYPES.includes(mimeType))) {
    throw new Error("This inline photo cannot be saved. Remove it or attach it as a file.");
  }
  const disposition = contentId ? "inline" : "attachment";
  if (isPrintableAscii(attachment.filename)) {
    return [
      `Content-Type: ${mimeType}; name=${quoteParam(attachment.filename)}`,
      `Content-Disposition: ${disposition}; filename=${quoteParam(attachment.filename)}`,
    ];
  }
  const extended = encodeURIComponent(attachment.filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return [
    `Content-Type: ${mimeType}; name="${encodeHeaderText(attachment.filename).replace(/\r\n /g, " ")}"`,
    `Content-Disposition: ${disposition}; filename*=UTF-8''${extended}`,
  ];
}

interface OutgoingAttachment {
  readonly contentId?: string | undefined;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface OutgoingMessage {
  readonly from?: string | undefined;
  readonly to: readonly MailAddress[];
  readonly cc?: readonly MailAddress[];
  readonly bcc?: readonly MailAddress[];
  readonly subject: string;
  readonly text: string;
  readonly html?: string | undefined;
  readonly inReplyTo?: string | undefined;
  readonly references?: string | undefined;
  readonly attachments?: readonly OutgoingAttachment[];
}

function textPart(type: "plain" | "html", body: string) {
  return [
    `Content-Type: text/${type}; charset=UTF-8`,
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(encoder.encode(body.replace(/\r?\n/g, "\r\n"))),
  ].join("\r\n");
}

function filePart(attachment: OutgoingAttachment) {
  return [
    ...attachmentHeaders(attachment),
    ...(attachment.contentId ? [`Content-ID: <${attachment.contentId}>`] : []),
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(attachment.bytes),
  ].join("\r\n");
}

function multipart(type: "mixed" | "alternative" | "related", boundary: string, parts: string[]) {
  return [
    `Content-Type: multipart/${type}; boundary="${boundary}"`,
    "",
    ...parts.map((part) => `--${boundary}\r\n${part}`),
    `--${boundary}--`,
  ].join("\r\n");
}

export function isMailSender(email: string) {
  return /^[\w!#$%&'*+\-/=?^_`{|}~]+(?:\.[\w!#$%&'*+\-/=?^_`{|}~]+)*@(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z\d]+$/i.test(
    email,
  );
}

export function buildMimeMessage(message: OutgoingMessage, boundary: string): string {
  const headers = ["MIME-Version: 1.0"];
  if (message.from !== undefined) {
    if (!isMailSender(message.from)) {
      throw new Error("Choose a valid sending address.");
    }
    headers.push(`From: ${message.from}`);
  }
  if (message.to.length > 0) headers.push(`To: ${encodeAddressList(message.to)}`);
  if (message.cc && message.cc.length > 0) headers.push(`Cc: ${encodeAddressList(message.cc)}`);
  if (message.bcc && message.bcc.length > 0) {
    headers.push(`Bcc: ${encodeAddressList(message.bcc)}`);
  }
  headers.push(`Subject: ${encodeHeaderText(message.subject.replace(/[\r\n]+/g, " "))}`);
  if (message.inReplyTo) headers.push(`In-Reply-To: ${message.inReplyTo.replace(/[\r\n]+/g, " ")}`);
  if (message.references)
    headers.push(`References: ${message.references.replace(/[\r\n]+/g, " ")}`);

  let body = textPart("plain", message.text);
  const attachments = message.attachments ?? [];
  const files = attachments.filter((item) => !item.contentId);
  const photos = attachments.filter((item) => item.contentId);
  if (
    photos.some((photo) => !photo.bytes.length || !message.html?.includes(`cid:${photo.contentId}`))
  ) {
    throw new Error("An inline photo is missing from this message.");
  }
  if (message.html) {
    let html = textPart("html", message.html);
    if (photos.length) {
      html = multipart("related", `photos-${boundary}`, [html, ...photos.map(filePart)]);
    }
    body = multipart("alternative", `body-${boundary}`, [body, html]);
  }
  if (files.length) body = multipart("mixed", boundary, [body, ...files.map(filePart)]);
  return [...headers, body, ""].join("\r\n");
}

export function encodeRawMessage(mime: string): string {
  return bytesToBase64Url(encoder.encode(mime));
}

export type ReplyMode = "reply" | "replyAll" | "forward";

export interface ComposeSeed {
  readonly from?: string | undefined;
  readonly to: readonly MailAddress[];
  readonly cc: readonly MailAddress[];
  readonly bcc?: readonly MailAddress[];
  readonly subject: string;
  readonly text: string;
  readonly html?: string | undefined;
  readonly threadId?: string;
  readonly inReplyTo?: string;
  readonly references?: string;
}

function uniqueAddresses(addresses: readonly MailAddress[], exclude: readonly string[] = []) {
  const seen = new Set(exclude.map((email) => email.trim().toLowerCase()));
  return addresses.filter((address) => {
    const key = address.email.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function prefixedSubject(subject: string, prefix: "Re" | "Fwd") {
  const pattern = prefix === "Re" ? /^\s*re\s*:/i : /^\s*(fwd?|fw)\s*:/i;
  return pattern.test(subject) ? subject : `${prefix}: ${subject}`;
}

export function formatMailDate(date: Date, timeZone?: string) {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}

export function messageText(message: ParsedMessage) {
  return message.content.text ?? htmlToText(message.content.html ?? "");
}

/** Rough text rendering of an HTML body for quoting; DOM-free so it also runs in tests. */
function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function replyEnvelope(
  original: Pick<ParsedMessage, "from" | "to" | "cc" | "replyTo" | "subject"> & {
    readonly labelIds?: readonly string[];
  },
  mode: Exclude<ReplyMode, "forward">,
  myEmails: readonly string[],
  support?: { readonly direction?: "inbound" | "outbound" },
) {
  // A group can rewrite From to a verified alias. Older Gmail copies default to an empty label list.
  const sent =
    !support && original.labelIds?.length ? original.labelIds.includes("SENT") : undefined;
  const own = new Set(myEmails.map((email) => email.trim().toLowerCase()));
  if (sent && original.from) own.add(original.from.email.trim().toLowerCase());
  const isMine = ({ email }: MailAddress) => {
    const key = email.trim().toLowerCase();
    return own.has(key) || (!support && own.has(key.replace(/\+[^@]+@/, "@")));
  };
  const others = (addresses: readonly MailAddress[]) =>
    addresses.filter((address) => !isMine(address));
  const fromMe = original.from !== null && isMine(original.from);
  const replyTo = others(original.replyTo);
  // A group can rewrite From to Support. Older copies may have no direction or be marked outbound.
  const outbound = support
    ? fromMe
      ? support.direction !== "inbound" && replyTo.length === 0
      : support.direction === "outbound"
    : (sent ?? fromMe);
  const primary = outbound
    ? original.to
    : replyTo.length > 0
      ? replyTo
      : original.from
        ? [original.from]
        : [];
  const targets = others(primary);
  const to = uniqueAddresses(support || targets.length ? targets : primary);
  const cc =
    mode === "replyAll" && to.length > 0
      ? uniqueAddresses(
          others(outbound ? original.cc : [...original.to, ...original.cc]),
          to.map((address) => address.email),
        )
      : [];
  return {
    to,
    cc,
    subject: prefixedSubject(original.subject, "Re"),
  };
}

/**
 * Seeds a reply, reply-all or forward the way Gmail does: replying to your own message goes back
 * to its recipients, reply-all drops your own addresses, and threading headers chain the
 * original's Message-ID onto its References.
 */
export function deriveReply(
  original: ParsedMessage,
  mode: ReplyMode,
  myEmails: readonly string[],
  timeZone?: string,
): ComposeSeed {
  const threading = {
    threadId: original.threadId,
    ...(original.messageId ? { inReplyTo: original.messageId } : {}),
    ...(original.messageId || original.references
      ? {
          references: [original.references, original.messageId]
            .filter((value): value is string => Boolean(value))
            .join(" "),
        }
      : {}),
  };
  const fromLabel = original.from ? formatAddress(original.from) : "";

  if (mode === "forward") {
    const header = [
      "---------- Forwarded message ---------",
      `From: ${fromLabel}`,
      `Date: ${formatMailDate(original.date, timeZone)}`,
      `Subject: ${original.subject}`,
      `To: ${original.to.map(formatAddress).join(", ")}`,
      ...(original.cc.length > 0 ? [`Cc: ${original.cc.map(formatAddress).join(", ")}`] : []),
    ].join("\n");
    return {
      to: [],
      cc: [],
      subject: prefixedSubject(original.subject, "Fwd"),
      text: `\n\n${header}\n\n${messageText(original)}`,
      ...threading,
    };
  }

  const quoted = messageText(original)
    .split(/\r?\n/)
    .map((line) => (line.startsWith(">") ? `>${line}` : `> ${line}`))
    .join("\n");
  return {
    ...replyEnvelope(original, mode, myEmails),
    text: `\n\nOn ${formatMailDate(original.date, timeZone)}, ${fromLabel} wrote:\n${quoted}`,
    ...threading,
  };
}

export function draftSeed(draft: ParsedMessage): ComposeSeed {
  return {
    from: draft.from?.email,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    ...draftBody(draft.content.html, messageText(draft)),
    threadId: draft.threadId,
    ...(draft.inReplyTo ? { inReplyTo: draft.inReplyTo } : {}),
    ...(draft.references ? { references: draft.references } : {}),
  };
}

export function canEditDraft(draft: ParsedMessage) {
  const { html, pendingBodies, attachments } = draft.content;
  if (pendingBodies.length) return false;
  const ids = inlinePhotoIds(html);
  if (!ids) return false;
  for (const file of attachments) {
    if (!file.inline) continue;
    if (
      !file.contentId ||
      !PHOTO_ID.test(file.contentId) ||
      !PHOTO_TYPES.includes(file.mimeType) ||
      (!file.attachmentId && !file.data) ||
      !ids.delete(file.contentId)
    )
      return false;
  }
  return ids.size === 0;
}
