import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";

import type { ItemRef } from "../links/itemRef";
import { replyEnvelope } from "./compose";
import { parseAddressList, type MailAddress } from "./mime";
import type { SharedAccounts, SharedMessage, SupportFields } from "./sharedMailApi";

export interface SharedMailbox {
  readonly mailbox: string;
  readonly route: string;
  readonly support: boolean;
  readonly folder: "inbox" | "sent" | "drafts" | "all";
  readonly title: string;
  readonly search: string;
}

export const SUPPORT_FOLDERS = [
  { id: "INBOX", name: "Inbox", folder: "inbox" },
  { id: "SENT", name: "Sent", folder: "sent" },
  { id: "DRAFT", name: "Drafts", folder: "drafts" },
  { id: "ALL", name: "All mail", folder: "all" },
] as const;

export const TEAMMATE_FOLDERS = [
  { id: "ALL", name: "All", folder: "all" },
  { id: "INBOX", name: "Inbox", folder: "inbox" },
  { id: "SENT", name: "Sent", folder: "sent" },
] as const;

// An unavailable shared link must never fall back to a similarly named personal Gmail thread.
export function sharedMailbox(
  accounts: SharedAccounts,
  params: URLSearchParams,
): SharedMailbox | null {
  const route = params.get("mailbox")?.toLowerCase();
  const search = params.get("q")?.trim().slice(0, 500) ?? "";
  if (!route) return null;
  if (route === "support") {
    if (!accounts.support) return null;
    const label = params.get("supportDraft") ? "DRAFT" : params.get("label");
    const { name, folder } =
      SUPPORT_FOLDERS.find((option) => option.id === label) ?? SUPPORT_FOLDERS[0];
    return {
      mailbox: accounts.support,
      route,
      support: true,
      title: `Support · ${name}`,
      folder,
      search: folder === "drafts" ? "" : search,
    };
  }
  const mailbox =
    route === "crm" ? route : accounts.accounts.find((email) => email.toLowerCase() === route);
  if (!mailbox || mailbox.toLowerCase() === accounts.support?.toLowerCase()) return null;
  const filter =
    route === "crm"
      ? undefined
      : TEAMMATE_FOLDERS.find((option) => option.id === params.get("label"));
  return {
    mailbox,
    route,
    support: false,
    title: route === "crm" ? "All CRM mail" : mailbox,
    folder: filter?.folder ?? "all",
    search,
  };
}

export const sharedMailItemId = (threadId: string) => `shared-mail:${threadId}`;

export function sharedThreadRef(
  account: Pick<SharedMailbox, "support">,
  threadId: string,
  url?: string,
): ItemRef {
  // A teammate's mailbox excludes their own address. Use the staff-visible copy for every viewer.
  const mailbox = account.support ? "support" : "crm";
  return {
    id: sharedMailItemId(threadId),
    kind: "shared-mail",
    ...(!account.support ? { staffWide: true } : {}),
    title: account.support ? "Support conversation" : "CRM conversation",
    url: url ?? `/mail?${new URLSearchParams({ mailbox, thread: threadId })}`,
  };
}

export function mergeMailPages<T extends { readonly id: string }>(
  first: readonly T[],
  second: readonly T[],
) {
  const seen = new Set<string>();
  return [...first, ...second].filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
}

export function sharedAttachmentUrl(value: string | null) {
  if (!value) return null;
  const url = URL.parse(
    value,
    value.startsWith("/internal/crm/") ? `https://${TITLECAT_ADMIN_HOSTNAME}` : undefined,
  );
  return url?.origin === `https://${TITLECAT_ADMIN_HOSTNAME}` && !url.username && !url.password
    ? url.href
    : null;
}

export interface SupportReply {
  readonly helpWrite?: boolean;
  readonly message: SharedMessage;
  readonly mode: "reply" | "replyAll";
  readonly latestId: string;
  readonly threadId: string;
}

function supportAddresses(value: string) {
  if (/[\r\n]/.test(value)) return [];
  return parseAddressList(value).filter(({ email }) => {
    const [local, domain, extra] = email.split("@");
    if (!local || !domain || extra !== undefined || email.length > 254 || local.length > 64) {
      return false;
    }
    return (
      local.split(".").every((part) => /^[\w!#$%&'*+/=?^`{|}~-]+$/.test(part)) &&
      domain.includes(".") &&
      domain.split(".").every((part) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(part))
    );
  });
}

export function supportReplyEnvelope(
  sender: string,
  message: SharedMessage,
  mode: SupportReply["mode"],
) {
  return replyEnvelope(
    {
      from: supportAddresses(message.from)[0] ?? null,
      to: supportAddresses(message.to),
      cc: supportAddresses(message.cc),
      replyTo: supportAddresses(message.reply_to),
      subject: message.subject ?? "",
    },
    mode,
    [sender, ...(message.support_aliases ?? [])],
    message,
  );
}

export function supportRecipients(sender: string, reply: SupportReply): SupportFields {
  const { to, cc, subject } = supportReplyEnvelope(sender, reply.message, reply.mode);
  const recipients = (addresses: readonly MailAddress[]) =>
    addresses.map((address) => address.email).join(", ");
  return { to: recipients(to), cc: recipients(cc), bcc: "", subject, body: "" };
}
