import { mailBriefItem } from "../mail/agentPrompt";
import { formatMailDate, messageText } from "../mail/compose";
import { getThread } from "../mail/gmailApi";
import { readMailAccount, readThreadBody } from "../mail/mailStore";
import { formatAddress, type ParsedMessage, parseMessage, splitQuotedText } from "../mail/mime";
import { slackMessageObject } from "../slack/agentPrompt";
import type { MentionNames } from "../slack/mrkdwn";
import { fetchPermalink, type SlackMessage } from "../slack/slackApi";
import type { MessageAuthor } from "../slack/slackLogic";
import type { CalendarEntry } from "../calendar/calendarEvents";
import { calendarStore } from "../calendar/calendarStore";
import { eventBriefItem } from "../calendar/eventText";
import type { CrmCompany, CrmIssue, CrmPerson } from "../crm/crmApi";
import {
  domainGroup,
  calendarEventRef,
  crmCompanyRef,
  crmIssueRef,
  crmPersonRef,
  emailItemRef,
  type ItemRef,
  slackMessageId,
  slackMessageRef,
} from "../links/itemRef";
import type { SelectableItem } from "./selectionStore";

// One builder per kind of Workspace item. Each captures what its row knows when it is selected,
// and reads the rest (a whole mail thread, a permalink) only when the selection is sent.

const lines = (values: ReadonlyArray<string | null | undefined | false>) =>
  values.filter((value): value is string => typeof value === "string" && value !== "").join("\n");

export const slackMessageKey = slackMessageId;

export function slackMessageItem(input: {
  readonly channel: string;
  readonly message: SlackMessage;
  /** "#general", or "a direct message with Ana". */
  readonly conversation: string;
  readonly title: string;
  readonly author: (message: SlackMessage) => MessageAuthor;
  readonly names: MentionNames;
}): SelectableItem {
  const { channel, message } = input;
  return {
    key: slackMessageKey(channel, message.ts),
    kind: "slack-message",
    title: input.title,
    load: async () => {
      const permalink = await fetchPermalink(channel, message.ts).catch(() => null);
      const ref = slackMessageRef(channel, message.ts, input.title, message.text);
      const object = await slackMessageObject({
        channel,
        conversation: input.conversation,
        message,
        title: input.title,
        ref,
        permalink,
        author: input.author,
        names: input.names,
      });
      return { ref, content: object.body, object };
    },
  };
}

async function threadMessages(threadId: string): Promise<ReadonlyArray<ParsedMessage>> {
  const email = readMailAccount();
  const cached = email === undefined ? undefined : readThreadBody(email, threadId);
  const thread = cached ?? (await getThread(threadId));
  return (thread.messages ?? []).map(parseMessage);
}

const sentOnly = (messages: ReadonlyArray<ParsedMessage>) =>
  messages.filter((message) => !message.labelIds.includes("DRAFT"));

export const mailThreadKey = (threadId: string) => `mail-thread:${threadId}`;

/** A thread from the list, read whole from the cache or Gmail when sent. */
export function mailThreadItem(thread: {
  readonly id: string;
  readonly subject: string;
}): SelectableItem {
  const title = thread.subject || "(no subject)";
  return {
    key: mailThreadKey(thread.id),
    kind: "email",
    title,
    load: async () => {
      const messages = await threadMessages(thread.id);
      const item = mailBriefItem(thread.id, messages, readMailAccount() ?? "unknown");
      const sent = sentOnly(messages);
      const last = sent.at(-1);
      return {
        ref: emailItemRef(sent, thread.id, title, {
          group: domainGroup(sent[0]?.from?.email),
          snippet: last ? splitQuotedText(messageText(last)).body : null,
        }),
        content: item === null ? `Email thread: ${title}` : `Subject: ${title}\n${item.context}`,
      };
    },
  };
}

export const mailMessageKey = (messageId: string) => `mail-message:${messageId}`;

/** One message of the open thread; it links the session to the whole thread. */
export function mailMessageItem(
  message: ParsedMessage,
  thread: { readonly ref: ItemRef | null },
): SelectableItem {
  const from = message.from ? formatAddress(message.from) : "Unknown sender";
  const subject = message.subject || "(no subject)";
  return {
    key: mailMessageKey(message.id),
    kind: "email",
    title: `${message.from?.name || message.from?.email || "Unknown"}: ${subject}`,
    load: () =>
      Promise.resolve({
        ref: thread.ref,
        content: lines([
          `Subject: ${subject}`,
          `From: ${from}, ${formatMailDate(message.date)}`,
          message.to.length > 0 && `To: ${message.to.map(formatAddress).join(", ")}`,
          message.cc.length > 0 && `Cc: ${message.cc.map(formatAddress).join(", ")}`,
          "",
          splitQuotedText(messageText(message)).body,
        ]),
      }),
  };
}

const crmItem = (ref: ItemRef | null, content: string): SelectableItem | null =>
  ref === null
    ? null
    : {
        key: ref.id,
        kind: ref.kind,
        title: ref.title,
        load: () => Promise.resolve({ ref, content }),
      };

export function crmIssueItem(
  issue: CrmIssue,
  companies: ReadonlyArray<{ readonly name: string }> = [],
): SelectableItem | null {
  const description = issue.description?.trim();
  return crmItem(
    crmIssueRef(issue.id, `${issue.identifier} ${issue.title}`, { snippet: issue.description }),
    lines([
      `CRM issue ${issue.identifier}: ${issue.title}`,
      `Issue id: ${issue.id}`,
      `Status: ${issue.state.name ?? "none"}`,
      `Assignee: ${issue.assignee?.name ?? issue.assignee?.email ?? "unassigned"}`,
      issue.dueDate && `Due: ${issue.dueDate}`,
      issue.project?.name && `Project: ${issue.project.name}`,
      companies.length > 0 && `Companies: ${companies.map((company) => company.name).join(", ")}`,
      description && `Description:\n${description}`,
    ]),
  );
}

export function crmCompanyItem(company: CrmCompany): SelectableItem | null {
  return crmItem(
    crmCompanyRef(company.id, company.name),
    lines([
      `Company: ${company.name}`,
      `Company id: ${company.id}`,
      company.domains?.length ? `Domains: ${company.domains.join(", ")}` : null,
      company.stage && `Stage: ${company.stage}`,
      company.status && `Status: ${company.status}`,
      company.summary && `Summary: ${company.summary}`,
    ]),
  );
}

export function crmPersonItem(person: CrmPerson): SelectableItem | null {
  return crmItem(
    crmPersonRef(person.id, person.name || person.email),
    lines([
      `Person: ${person.name || person.email}`,
      `Person id: ${person.id}`,
      `Email: ${person.email}`,
      person.title && `Title: ${person.title}`,
      person.summary && `Summary: ${person.summary}`,
    ]),
  );
}

export const calendarEntryKey = (entry: CalendarEntry) => `calendar-entry:${entry.key}`;

export function calendarEntryItem(entry: CalendarEntry): SelectableItem {
  return {
    key: calendarEntryKey(entry),
    kind: "calendar-event",
    title: entry.event.summary?.trim() || "(No title)",
    load: () => {
      const { timeZone, hour12 } = calendarStore.getSnapshot().settings;
      return Promise.resolve({
        ref: calendarEventRef(entry.event),
        content: eventBriefItem(entry, timeZone, hour12).context,
      });
    },
  };
}
