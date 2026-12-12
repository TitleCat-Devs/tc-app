import type { ItemRef } from "../links/itemRef";
import {
  MailContextError,
  mailConversation,
  mailSizeLimit,
  type MailEntry,
} from "../mail/agentPrompt";
import { formatAddress } from "../mail/mime";
import { getThread, type CrmActivity } from "./crmApi";

function addresses(value: CrmActivity["data"]["from"]): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if ("length" in value) return value.map(addresses).filter(Boolean).join(", ");
  const name = value.name ?? "";
  return value.email ? formatAddress({ name, email: value.email }) : name;
}

type ThreadPage = Awaited<ReturnType<typeof getThread>>;

function samePage(selected: ThreadPage, current: ThreadPage) {
  return (
    selected.pagination.hasMore === current.pagination.hasMore &&
    selected.messages.length === current.messages.length &&
    selected.messages.every(
      ({ id, visibility }, index) =>
        id === current.messages[index]?.id && visibility === current.messages[index]?.visibility,
    )
  );
}

export async function loadCrmConversation(
  threadId: string,
  ref: ItemRef,
  selected: ThreadPage,
  signal: AbortSignal,
  onProgress: (loaded: number) => void,
) {
  const checkSize = mailSizeLimit();
  const entries: MailEntry[] = [];
  const seen = new Map<string, string>();
  const changed = () =>
    new MailContextError({
      message: "Couldn’t verify the whole conversation. Refresh and try again.",
    });
  // CRM also has sent messages outside Gmail. Re-read every page under CRM's
  // visibility rules, even if the viewer opened an older page.
  for (let page = 1; ; page++) {
    signal.throwIfAborted();
    const current = await getThread(threadId, signal, page);
    signal.throwIfAborted();
    const { messages, pagination } = current;
    if (pagination.page !== page || (page === 1000 && pagination.hasMore)) throw changed();
    if (page === selected.pagination.page && !samePage(selected, current)) throw changed();
    const before = seen.size;
    for (const { id, visibility, kind, threadId: parent, subject, occurredAt, data } of messages) {
      if (seen.has(id)) {
        if (seen.get(id) !== visibility) throw changed();
        continue;
      }
      seen.set(id, visibility);
      if (visibility !== "staff") continue;
      if (kind !== "email" || parent !== threadId) throw changed();
      if (data.truncated || (data.text == null && !data.attachments?.length)) {
        throw new MailContextError({
          message: "A message couldn’t be loaded in full. Nothing was added.",
        });
      }
      entries.push({
        from: addresses(data.from),
        to: addresses(data.to),
        cc: addresses(data.cc),
        date: Date.parse(occurredAt),
        subject,
        files: data.attachments?.map(({ name }) => name) ?? [],
        body: checkSize(data.text ?? ""),
      });
    }
    if (seen.size === before) throw changed();
    onProgress(entries.length);
    if (!pagination.hasMore) {
      if (page < selected.pagination.page) throw changed();
      break;
    }
  }
  if (!entries.length) {
    throw new MailContextError({ message: "There are no staff messages in this conversation." });
  }
  return mailConversation({
    messages: entries.reverse(),
    ref,
    mailbox: undefined,
    source: "CRM mail",
  });
}
