import { mailThreadObject } from "../mail/agentPrompt";
import { messageText } from "../mail/compose";
import { getThread } from "../mail/gmailApi";
import { readMailAccount, readThreadBody } from "../mail/mailStore";
import { type ParsedMessage, parseMessage, splitQuotedText } from "../mail/mime";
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
  crmCompanyRef,
  crmPersonRef,
  emailItemRef,
  type ItemRef,
  slackMessageId,
} from "../links/itemRef";
import type { SelectableItem } from "./selectionStore";

// One builder per kind of Workspace item. Each captures what its row knows when it is selected,
// and reads the rest (a whole mail thread, a permalink) only when the selection is sent.

export const slackMessageKey = slackMessageId;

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
