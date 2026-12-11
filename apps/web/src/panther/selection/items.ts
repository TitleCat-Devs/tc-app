import { mailThreadObject } from "../mail/agentPrompt";
import { messageText } from "../mail/compose";
import { getThread } from "../mail/gmailApi";
import { readMailAccount, readThreadBody } from "../mail/mailStore";
import { type ParsedMessage, parseMessage, splitQuotedText } from "../mail/mime";
import { slackMessageObject } from "../slack/agentPrompt";
import type { MentionNames } from "../slack/mrkdwn";
import { fetchPermalink, type SlackMessage } from "../slack/slackApi";
import type { MessageAuthor } from "../slack/slackLogic";
import type { CalendarEntry } from "../calendar/calendarEvents";
import { calendarStore } from "../calendar/calendarStore";
import { calendarEventObject } from "../calendar/eventText";
import type { CrmCompany, CrmIssue, CrmPerson } from "../crm/crmApi";
import {
  type CrmCompanyName,
  crmCompanyObject,
  crmIssueItemRef,
  crmPersonObject,
  loadCrmIssueObject,
} from "../crm/crmObject";
import type { WorkObject } from "../objects/workObject";
import {
  domainGroup,
  calendarEventRef,
  crmCompanyRef,
  crmPersonRef,
  emailItemRef,
  type ItemRef,
  slackMessageId,
  slackMessageRef,
} from "../links/itemRef";
import type { SelectableItem } from "./selectionStore";

// One builder per kind of Workspace item. Each captures what its row knows when it is selected,
// and reads the rest (a whole mail thread, a permalink) only when the selection is sent.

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
      const sent = sentOnly(messages);
      const last = sent.at(-1);
      const ref = emailItemRef(sent, thread.id, title, {
        group: domainGroup(sent[0]?.from?.email),
        snippet: last ? splitQuotedText(messageText(last)).body : null,
      });
      const object = mailThreadObject({ messages, ref, myEmail: readMailAccount() });
      return object === null
        ? { ref, content: `Email thread: ${title}` }
        : { ref, content: object.body, object };
    },
  };
}

export const mailMessageKey = (messageId: string) => `mail-message:${messageId}`;

/** One message of the open thread; it links the session to the whole thread. */
export function mailMessageItem(
  message: ParsedMessage,
  thread: { readonly ref: ItemRef | null },
): SelectableItem {
  const subject = message.subject || "(no subject)";
  return {
    key: mailMessageKey(message.id),
    kind: "email",
    title: `${message.from?.name || message.from?.email || "Unknown"}: ${subject}`,
    load: () => {
      const object = mailThreadObject({
        messages: [message],
        ref: thread.ref,
        myEmail: readMailAccount(),
      });
      return Promise.resolve(
        object === null
          ? { ref: thread.ref, content: `Email: ${subject}` }
          : { ref: thread.ref, content: object.body, object },
      );
    },
  };
}

const crmItem = (
  ref: ItemRef | null,
  object: () => WorkObject | Promise<WorkObject>,
): SelectableItem | null =>
  ref === null
    ? null
    : {
        key: ref.id,
        kind: ref.kind,
        title: ref.title,
        load: async () => {
          const loaded = await object();
          return { ref, content: loaded.body, object: loaded };
        },
      };

export function crmIssueItem(
  issue: CrmIssue,
  companies: ReadonlyArray<CrmCompanyName> = [],
): SelectableItem | null {
  return crmItem(crmIssueItemRef(issue, companies), () => loadCrmIssueObject(issue, companies));
}

export function crmCompanyItem(company: CrmCompany): SelectableItem | null {
  return crmItem(crmCompanyRef(company.id, company.name), () => crmCompanyObject(company));
}

export function crmPersonItem(person: CrmPerson): SelectableItem | null {
  return crmItem(crmPersonRef(person.id, person.name || person.email), () =>
    crmPersonObject(person),
  );
}

export const calendarEntryKey = (entry: CalendarEntry) => `calendar-entry:${entry.key}`;

export function calendarEntryItem(entry: CalendarEntry): SelectableItem {
  return {
    key: calendarEntryKey(entry),
    kind: "calendar-event",
    title: entry.event.summary?.trim() || "(No title)",
    load: () => {
      const { settings, calendars } = calendarStore.getSnapshot();
      const object = calendarEventObject(entry, {
        timeZone: settings.timeZone,
        hour12: settings.hour12,
        calendar: calendars.find((calendar) => calendar.id === entry.calendarId),
      });
      return Promise.resolve({ ref: calendarEventRef(entry.event), content: object.body, object });
    },
  };
}
