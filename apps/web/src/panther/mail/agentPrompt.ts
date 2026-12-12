import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { emailItemIds, type ItemRef } from "../links/itemRef";
import { mapLimit } from "../mapLimit";
import { workObject, type WorkObject } from "../objects/workObject";
import { messageText } from "./compose";
import { getAttachment } from "./gmailApi";
import { base64UrlToBytes, decodeBytes, formatAddress, type ParsedMessage } from "./mime";
import { sharedThreadRef, type SharedMailbox } from "./sharedMail";
import { fetchSharedBody, fetchSharedThread, type SharedMessage } from "./sharedMailApi";

export const MAIL_DRAFT_PROMPT =
  "Draft a concise reply to the attached conversation. Match the tone of earlier replies and address each open question. Return only the plain-text email body for my review, without headers or commentary. Do not send anything.";

export class MailContextError extends Schema.TaggedError<
  MailContextError,
  { readonly brand: unique symbol }
>()("MailContextError", { message: Schema.String }) {}

export const isMailContextError = Schema.is(MailContextError);

export function mailSizeLimit() {
  const encoder = new TextEncoder();
  let bytes = 0;
  return (body: string) => {
    bytes += encoder.encode(body).byteLength;
    if (bytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
      throw new MailContextError({
        message: "This conversation is too large. Add an individual email instead.",
      });
    }
    return body;
  };
}

export interface MailEntry {
  readonly from: string;
  readonly to: string;
  readonly cc: string;
  readonly date: number;
  readonly subject: string | null;
  readonly body: string;
  readonly files: readonly string[];
}

export function mailConversation(input: {
  readonly messages: readonly MailEntry[];
  readonly ref: ItemRef | null;
  readonly mailbox: string | undefined;
  readonly source: string;
}): WorkObject {
  const { messages, ref, mailbox, source } = input;
  const latest = messages.at(-1);
  if (!latest)
    throw new MailContextError({ message: "There are no sent or received messages to add." });
  const headers = (message: MailEntry) =>
    [
      { label: "To", value: message.to },
      { label: "Cc", value: message.cc },
      { label: "Attachments (names only)", value: message.files.join(", ") },
    ].filter((field) => field.value);
  const author = (message: MailEntry) => ({
    author: message.from || "Unknown sender",
    ...(Number.isFinite(message.date) ? { at: new Date(message.date).toISOString() } : {}),
  });
  return workObject({
    kind: ref?.kind ?? "email",
    ref,
    title: latest.subject || "(no subject)",
    body: latest.body,
    details: {
      complete: true,
      ...(ref?.staffWide === true && ref.kind === "shared-mail" ? { staffWide: true } : {}),
      source,
      ...author(latest),
      fields: [
        ...(mailbox ? [{ label: "Mailbox", value: mailbox }] : []),
        { label: "Messages", value: String(messages.length) },
        ...headers(latest),
      ],
      thread: messages.slice(0, -1).map((message) => ({
        ...author(message),
        body: [
          ...(message.subject && message.subject !== latest.subject
            ? ["Subject: " + message.subject]
            : []),
          ...headers(message).map(({ label, value }) => label + ": " + value),
          "",
          message.body,
        ].join("\n"),
      })),
    },
  });
}

// Gmail can return a large text part by attachment ID. Only retrieve message text, never files or inline media.
async function gmailText(message: ParsedMessage, signal: AbortSignal) {
  const { content } = message;
  if (!content.pendingBodies.length) return messageText(message);
  const usePlain =
    !!content.text || content.pendingBodies.some((part) => part.mimeType === "text/plain");
  const parts: string[] = [];
  for (const part of content.pendingBodies) {
    if ((part.mimeType === "text/plain") !== usePlain) continue;
    signal.throwIfAborted();
    const data = await getAttachment(message.id, part.attachmentId, signal);
    const bytes = base64UrlToBytes(data);
    if (!data || (part.size !== undefined && part.size !== bytes.byteLength))
      throw new MailContextError({
        message: "Gmail couldn’t load a message. Refresh and try again.",
      });
    parts.push(decodeBytes(bytes, part.charset));
  }
  if (usePlain) return [content.text, ...parts].filter(Boolean).join("\n\n");
  const html = [content.html, ...parts].filter(Boolean).join("\n");
  return messageText({ ...message, content: { ...content, html, text: null } });
}

export async function mailThreadObject(
  input: {
    readonly messages: readonly ParsedMessage[];
    readonly ref: ItemRef | null;
    readonly myEmail: string | undefined;
  },
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const checkSize = mailSizeLimit();
  const sent = input.messages.filter((message) => !message.labelIds.includes("DRAFT"));
  const messages = await mapLimit(sent, 3, async (message) => ({
    from: message.from ? formatAddress(message.from) : "",
    date: message.date.getTime(),
    subject: message.subject,
    to: message.to.map(formatAddress).join(", "),
    cc: message.cc.map(formatAddress).join(", "),
    files: message.content.attachments.filter((file) => !file.inline).map((file) => file.filename),
    body: checkSize(await gmailText(message, signal)),
  }));
  signal.throwIfAborted();
  const ids = emailItemIds(input.ref, sent);
  const object = mailConversation({
    messages,
    ref: ids.length ? input.ref : null,
    mailbox: input.myEmail,
    source: "Gmail",
  });
  return ids.length > 1 ? { ...object, emailIds: ids.slice(1) } : object;
}

async function sharedEntry(
  mailbox: string,
  message: SharedMessage,
  signal: AbortSignal,
): Promise<MailEntry> {
  signal.throwIfAborted();
  if (message.body !== undefined && message.truncated === false && message.files) {
    return { ...message, body: message.body, files: message.files };
  }
  if (message.truncated !== true) {
    // Older servers only return headers. Read the body under the same mailbox permissions.
    const result = await fetchSharedBody(mailbox, message.id, signal);
    if (!result.truncated) {
      return { ...message, body: result.body, files: result.attachments.map(({ name }) => name) };
    }
  }
  throw new MailContextError({
    message: "A message is too long to add in full. Nothing was added.",
  });
}

export async function sharedMailObject(
  input: {
    readonly account: SharedMailbox;
    readonly threadId: string;
    readonly selected: readonly SharedMessage[];
    readonly single?: boolean;
  },
  signal: AbortSignal,
  onProgress: (loaded: number) => void,
) {
  const { account, threadId, selected, single } = input;
  const { mailbox } = account;
  const pages: MailEntry[][] = [];
  const cursors = new Set<string>();
  const seen = new Set<string>();
  let page: string | undefined;
  const checkSize = mailSizeLimit();
  do {
    signal.throwIfAborted();
    const result = single
      ? { messages: selected, next_page: "" }
      : await fetchSharedThread(mailbox, threadId, signal, page, "text");
    if (!page && result.messages.at(-1)?.id !== selected.at(-1)?.id) {
      throw new MailContextError({
        message: "The conversation changed. Refresh mail and try again.",
      });
    }
    const unseen = result.messages.filter(({ id }) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (!unseen.length || cursors.has(result.next_page)) {
      throw new MailContextError({
        message: "Couldn’t load the whole conversation. Refresh mail and try again.",
      });
    }
    const entries = await mapLimit(unseen, 3, async (message) => {
      const entry = await sharedEntry(mailbox, message, signal);
      checkSize(entry.body);
      return entry;
    });
    pages.push(entries);
    page = result.next_page;
    cursors.add(page);
    onProgress(seen.size);
  } while (page);
  signal.throwIfAborted();
  if (selected.some(({ id }) => !seen.has(id))) {
    throw new MailContextError({
      message: "A message is no longer available. Refresh mail and try again.",
    });
  }
  return mailConversation({
    messages: pages.reverse().flat(),
    ref: sharedThreadRef(account, threadId),
    mailbox: account.route === "crm" ? undefined : mailbox,
    source: account.support ? "Support" : "CRM mail",
  });
}
