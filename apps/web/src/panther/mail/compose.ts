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

function attachmentHeaders(attachment: OutgoingAttachment) {
  const mimeType = attachment.mimeType || "application/octet-stream";
  if (isPrintableAscii(attachment.filename)) {
    return [
      `Content-Type: ${mimeType}; name=${quoteParam(attachment.filename)}`,
      `Content-Disposition: attachment; filename=${quoteParam(attachment.filename)}`,
    ];
  }
  const extended = encodeURIComponent(attachment.filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return [
    `Content-Type: ${mimeType}; name="${encodeHeaderText(attachment.filename).replace(/\r\n /g, " ")}"`,
    `Content-Disposition: attachment; filename*=UTF-8''${extended}`,
  ];
}

interface OutgoingAttachment {
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface OutgoingMessage {
  readonly to: readonly MailAddress[];
  readonly cc?: readonly MailAddress[];
  readonly bcc?: readonly MailAddress[];
  readonly subject: string;
  readonly text: string;
  readonly inReplyTo?: string | undefined;
  readonly references?: string | undefined;
  readonly attachments?: readonly OutgoingAttachment[];
}

/**
 * Builds an RFC 2822 message. Gmail fills in From, Date and Message-ID for the sender and honors
 * Bcc from the raw headers without delivering the header itself.
 */
export function buildMimeMessage(message: OutgoingMessage, boundary: string): string {
  const headers = ["MIME-Version: 1.0"];
  if (message.to.length > 0) headers.push(`To: ${encodeAddressList(message.to)}`);
  if (message.cc && message.cc.length > 0) headers.push(`Cc: ${encodeAddressList(message.cc)}`);
  if (message.bcc && message.bcc.length > 0) {
    headers.push(`Bcc: ${encodeAddressList(message.bcc)}`);
  }
  headers.push(`Subject: ${encodeHeaderText(message.subject.replace(/[\r\n]+/g, " "))}`);
  if (message.inReplyTo) headers.push(`In-Reply-To: ${message.inReplyTo}`);
  if (message.references) headers.push(`References: ${message.references}`);

  const textHeaders = [
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
  ];
  const textBody = wrapBase64(encoder.encode(message.text.replace(/\r?\n/g, "\r\n")));
  const attachments = message.attachments ?? [];
  if (attachments.length === 0) {
    return [...headers, ...textHeaders, "", textBody, ""].join("\r\n");
  }
  const parts = [
    [...textHeaders, "", textBody].join("\r\n"),
    ...attachments.map((attachment) =>
      [
        ...attachmentHeaders(attachment),
        "Content-Transfer-Encoding: base64",
        "",
        wrapBase64(attachment.bytes),
      ].join("\r\n"),
    ),
  ];
  return [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    ...parts.map((part) => `--${boundary}\r\n${part}`),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

export function encodeRawMessage(mime: string): string {
  return bytesToBase64Url(encoder.encode(mime));
}

export type ReplyMode = "reply" | "replyAll" | "forward";

export interface ComposeSeed {
  readonly to: readonly MailAddress[];
  readonly cc: readonly MailAddress[];
  readonly bcc?: readonly MailAddress[];
  readonly subject: string;
  readonly text: string;
  readonly threadId?: string;
  readonly inReplyTo?: string;
  readonly references?: string;
}

function sameEmail(left: string, right: string) {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function uniqueAddresses(addresses: readonly MailAddress[], exclude: readonly string[]) {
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
  original: Pick<ParsedMessage, "from" | "to" | "cc" | "replyTo" | "subject">,
  mode: Exclude<ReplyMode, "forward">,
  myEmails: readonly string[],
  support?: { readonly direction?: "inbound" | "outbound" },
) {
  const fromMe =
    original.from !== null && myEmails.some((email) => sameEmail(email, original.from!.email));
  const replyTo = support ? uniqueAddresses(original.replyTo, myEmails) : original.replyTo;
  // A group can rewrite From to Support. Older copies may have no direction or be marked outbound.
  const outbound = fromMe
    ? !support || (support.direction !== "inbound" && replyTo.length === 0)
    : support?.direction === "outbound";
  const primary = outbound
    ? original.to
    : replyTo.length > 0
      ? replyTo
      : original.from
        ? [original.from]
        : [];
  const to = uniqueAddresses(primary, outbound && !support ? [] : myEmails);
  const cc =
    mode === "replyAll" && (!support || to.length > 0)
      ? uniqueAddresses(outbound ? original.cc : [...original.to, ...original.cc], [
          ...myEmails,
          ...to.map((address) => address.email),
        ])
      : [];
  return {
    to: support || to.length > 0 ? to : primary,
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
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    text: messageText(draft),
    threadId: draft.threadId,
    ...(draft.inReplyTo ? { inReplyTo: draft.inReplyTo } : {}),
    ...(draft.references ? { references: draft.references } : {}),
  };
}
