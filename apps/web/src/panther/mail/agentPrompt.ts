import { PROMPT_LINK_MAX_PROMPT_LENGTH } from "@t3tools/shared/promptLinks";

import { PANTHER_BRIEF_CONTEXT_MAX_LENGTH } from "../ai/briefPrompt";
import type { BriefItem } from "../ai/briefStore";
import type { ItemRef } from "../links/itemRef";
import { workObject, type WorkObject, type WorkObjectEntry } from "../objects/workObject";

import { formatMailDate, messageText } from "./compose";
import { formatAddress, type MailAddress, type ParsedMessage, splitQuotedText } from "./mime";

function messageBody(message: ParsedMessage) {
  return splitQuotedText(messageText(message)).body;
}

const sender = (message: ParsedMessage) =>
  message.from ? formatAddress(message.from) : "Unknown sender";

const addressList = (addresses: ReadonlyArray<MailAddress>) =>
  addresses.map(formatAddress).join(", ");

function truncate(text: string, max: number) {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 2)).trimEnd()} …`;
}

// The thread as plain text, newest message last and kept whole where possible, within `maxLength`.
function fitThread(intro: string, sent: readonly ParsedMessage[], maxLength: number): string {
  const render = (message: ParsedMessage, body: string) =>
    [
      `--- ${sender(message)}, ${formatMailDate(message.date)}`,
      ...(message.to.length > 0 ? [`To: ${addressList(message.to)}`] : []),
      ...(message.cc.length > 0 ? [`Cc: ${addressList(message.cc)}`] : []),
      "",
      body,
    ].join("\n");

  const bodies = sent.map(messageBody);
  const assemble = (from: number, olderLimit: number) => {
    const omitted = from > 0 ? [`(${from} earlier message${from === 1 ? "" : "s"} omitted)`] : [];
    const rendered = sent.slice(from).map((message, offset) => {
      const index = from + offset;
      const body =
        index === sent.length - 1 ? bodies[index]! : truncate(bodies[index]!, olderLimit);
      return render(message, body);
    });
    return [intro, ...omitted, ...rendered].join("\n\n");
  };

  for (let from = 0; from < sent.length; from++) {
    for (const olderLimit of [Number.POSITIVE_INFINITY, 1500, 600, 200]) {
      const text = assemble(from, olderLimit);
      if (text.length <= maxLength) return text;
    }
  }
  return truncate(assemble(Math.max(0, sent.length - 1), 0), maxLength);
}

const sentMessages = (messages: readonly ParsedMessage[]) =>
  messages.filter((message) => !message.labelIds.includes("DRAFT"));

/**
 * The prompt behind "Draft with my agent": the thread as plain text, sized to fit a
 * `/new?prompt=` link.
 */
export function buildAgentDraftPrompt(
  messages: readonly ParsedMessage[],
  myEmail: string,
  maxLength = PROMPT_LINK_MAX_PROMPT_LENGTH,
): string {
  const sent = sentMessages(messages);
  const subject = sent[0]?.subject || messages[0]?.subject || "(no subject)";
  const intro = [
    `Draft a reply from me (${myEmail}) to the email thread below.`,
    "Match the tone of my earlier messages, keep it concise, and answer every open question.",
    "Show me the draft to review. Do not send anything.",
    "",
    `Subject: ${subject}`,
  ].join("\n");
  return fitThread(intro, sent, maxLength);
}

/** The open thread as a brief and ask item; null until it has a sent message. */
export function mailBriefItem(
  threadId: string,
  messages: readonly ParsedMessage[],
  myEmail: string,
): BriefItem | null {
  const sent = sentMessages(messages);
  const newest = sent.at(-1);
  if (newest === undefined) return null;
  return {
    id: `mail:${threadId}`,
    version: newest.id,
    kind: "mail-thread",
    title: sent[0]?.subject || "(no subject)",
    context: fitThread(`I am ${myEmail}.`, sent, PANTHER_BRIEF_CONTEXT_MAX_LENGTH),
  };
}

/**
 * An email thread as a session carries it: the newest sent message with its headers, and the
 * earlier ones as its thread, each without the history it quotes. Null until a message is sent.
 */
export function mailThreadObject(input: {
  /** The thread as Gmail returns it, oldest first; drafts are left out. */
  readonly messages: ReadonlyArray<ParsedMessage>;
  readonly ref: ItemRef | null;
  /** The mailbox's address, so the agent knows which messages are the user's own. */
  readonly myEmail: string | undefined;
}): WorkObject | null {
  const sent = sentMessages(input.messages);
  const newest = sent.at(-1);
  if (newest === undefined) return null;
  const me = input.myEmail?.toLowerCase();
  const domain = sent
    .find((message) => message.from && message.from.email.toLowerCase() !== me)
    ?.from?.email.split("@")[1]
    ?.toLowerCase();
  const attachments = [
    ...new Set(
      sent.flatMap((message) =>
        message.content.attachments
          .filter((attachment) => !attachment.inline)
          .map((attachment) => attachment.filename),
      ),
    ),
  ];
  // A Date header that doesn't parse gives an invalid date, which toISOString throws on.
  const entry = (message: ParsedMessage): WorkObjectEntry => ({
    author: sender(message),
    ...(Number.isNaN(message.date.getTime()) ? {} : { at: message.date.toISOString() }),
    body: messageBody(message),
  });
  const main = entry(newest);
  const thread = sent.slice(0, -1).map(entry);
  const field = (label: string, value: string) => (value === "" ? [] : [{ label, value }]);
  return workObject({
    kind: "email",
    title: sent[0]?.subject || "(no subject)",
    ref: input.ref,
    body: main.body,
    details: {
      source: domain ? `Email from ${domain}` : "Email",
      author: main.author,
      at: main.at,
      fields: [
        ...field("To", addressList(newest.to)),
        ...field("Cc", addressList(newest.cc)),
        ...field("Attachments", attachments.join(", ")),
        ...field("Mailbox", input.myEmail ?? ""),
      ],
      ...(thread.length > 0 ? { thread } : {}),
    },
  });
}
