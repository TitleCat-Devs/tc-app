import { normalizeSearchText } from "../../lib/utils";
import type { Person } from "../people/peopleDirectory";
import type { ThreadSummary } from "./mailModel";
import type { MailAddress } from "./mime";

const filters = [
  ["from:", "From"],
  ["to:", "To"],
  ["subject:", "Subject"],
  ["has:attachment", "Attachments"],
  ["is:unread", "Unread"],
  ["is:starred", "Starred"],
  ["in:sent", "Sent"],
  ["in:inbox", "Inbox"],
  ["newer_than:7d", "Last 7 days"],
  ["cc:", "Cc"],
  ["bcc:", "Bcc"],
] as const;

export type MailSuggestion =
  | { kind: "person"; address: MailAddress; query: string }
  | { kind: "thread"; thread: ThreadSummary }
  | { kind: "subject"; subject: string; query: string }
  | { kind: "filter"; label: string; operator: string; query: string }
  | { kind: "search"; query: string };

export function recentMailThreads(...lists: readonly (readonly ThreadSummary[])[]) {
  const recent = new Map<string, ThreadSummary>();
  for (const list of lists) {
    for (const thread of list.slice(0, 100)) {
      if (!recent.has(thread.id)) recent.set(thread.id, thread);
    }
  }
  return [...recent.values()]
    .filter(
      (thread) =>
        thread.messageCount > 0 && !thread.labelIds.some((id) => id === "SPAM" || id === "TRASH"),
    )
    .sort((a, b) => b.date - a.date);
}

export function mailSearchIndex(
  myEmail: string,
  people: ReadonlyMap<string, Person> | undefined,
  ...lists: readonly (readonly ThreadSummary[])[]
) {
  const threads = recentMailThreads(...lists);
  return {
    contacts: mailContacts(myEmail, people, threads),
    threads: threads.map((thread) => ({
      thread,
      text: normalizeSearchText(
        `${thread.subject} ${thread.participants} ${thread.avatar?.name ?? ""} ${thread.avatar?.email ?? ""}`,
      ),
    })),
  };
}

export function mailContacts(
  myEmail: string,
  people: ReadonlyMap<string, Person> | undefined,
  threads: readonly ThreadSummary[],
  recent: readonly MailAddress[] = [],
) {
  const me = myEmail.toLowerCase();
  const contacts = new Map<string, MailAddress>();
  function addContact(email: string, name: string) {
    const key = email.toLowerCase();
    // Addresses from message headers must be a single Gmail search operand.
    if (contacts.has(key) || key === me || !/^[\w.%+'-]+@[\w.-]+$/.test(key)) return;
    contacts.set(key, { email, name: people?.get(key)?.name || name });
  }
  for (const address of recent) addContact(address.email, address.name);
  for (const { avatar } of threads) {
    if (avatar) addContact(avatar.email, avatar.name);
  }
  for (const [email, person] of people ?? []) addContact(email, person.name);
  return Array.from(contacts.values(), (address) => ({
    address,
    text: normalizeSearchText(`${address.name} ${address.email}`),
  }));
}

export function recipientSuggestions(
  input: string,
  contacts: ReturnType<typeof mailContacts>,
  selected: ReadonlySet<string>,
) {
  const query = normalizeSearchText(input);
  if (!query) return [];
  const terms = query.split(" ");
  const best: MailAddress[] = [];
  const other: MailAddress[] = [];
  for (const { address, text } of contacts) {
    const key = address.email.toLowerCase();
    if (selected.has(key) || !terms.every((term) => text.includes(term))) continue;
    if (key === query) best.unshift(address);
    else if (text.startsWith(query) || key.startsWith(query)) best.push(address);
    else other.push(address);
  }
  return [...best, ...other].slice(0, 6);
}

function quoteSubject(subject: string) {
  return `"${subject.replaceAll(/[\\"]/g, "\\$&").replaceAll(/[\r\n]+/g, " ")}"`;
}

export function mailSuggestions(value: string, index: ReturnType<typeof mailSearchIndex>) {
  const query = value.trim();
  // Only complete the last operand. Spaces inside a quoted phrase still belong to that operand.
  const parts = value.match(/(?:[^\s"]|"(?:[^"\\]|\\.)*"?)+|\s+/g);
  const last = parts?.at(-1)?.trimStart() ?? "";
  const prefix = value.slice(0, value.length - last.length).trimStart();
  const field = /^(-?(?:from|to|cc|bcc|subject):)/i.exec(last)?.[1]?.toLowerCase();
  const filtered = /(?:^|\s)-?\w+:/.test(prefix);
  const input = field ? last.slice(field.length) : filtered ? last : query;
  const terms = normalizeSearchText(input.replaceAll('"', "")).split(" ");
  const matches = (text: string) =>
    terms.every((term) =>
      term.length >= 3 || term.includes("@")
        ? text.includes(term)
        : text.startsWith(term) || text.includes(" " + term),
    );
  const rows: MailSuggestion[] = [];

  if (!field) {
    const token = last.toLowerCase();
    for (const [operator, label] of filters) {
      if (operator === token || prefix.includes(operator)) continue;
      if (!operator.startsWith(token) && !label.toLowerCase().startsWith(token)) continue;
      rows.push({ kind: "filter", label, operator, query: prefix + operator });
      if (rows.length === (token ? 3 : 5)) break;
    }
  }
  if (field?.endsWith("subject:")) {
    const seen = new Set<string>();
    for (const { thread } of index.threads) {
      const subject = thread.subject.trim();
      if (!subject || seen.has(subject)) continue;
      const text = normalizeSearchText(subject);
      if (!matches(text)) continue;
      seen.add(subject);
      rows.push({ kind: "subject", subject, query: prefix + field + quoteSubject(subject) });
      if (seen.size === 5) break;
    }
  } else if (field || input) {
    let count = 0;
    for (const { address, text } of index.contacts) {
      if (!matches(text)) continue;
      const { email } = address;
      rows.push({
        kind: "person",
        address,
        query: field
          ? prefix + field + email
          : `${filtered ? prefix : ""}{from:${email} to:${email}}`,
      });
      if (++count === (field ? 5 : 3)) break;
    }
  }
  if (!field && !filtered) {
    let count = 0;
    for (const { thread, text } of index.threads) {
      if (!matches(text)) continue;
      rows.push({ kind: "thread", thread });
      if (++count === 3) break;
    }
  }
  if (query) rows.push({ kind: "search", query });
  return rows;
}
