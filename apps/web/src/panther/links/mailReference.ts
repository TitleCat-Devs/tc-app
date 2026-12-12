import * as Schema from "effect/Schema";

import { gmailThreadRef } from "../mail/mailModel";
import { mailboxSignal } from "../mail/mailSync";
import { gmailIdentity } from "../mail/mime";
import { sharedThreadRef } from "../mail/sharedMail";
import { fetchSharedAccounts, fetchSharedThread } from "../mail/sharedMailApi";
import { isRecordUuid } from "../records/recordLinks";
import { titlecatErrorCode, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { workspaceRequest } from "../titlecat/workspaceApi";
import { activityItem, emailItemIds, presentRefs, type ItemRef } from "./itemRef";

const GMAIL_ID = /^[\da-f]{1,16}$/i;
const GMAIL_PATH = /^\/?(?:gmail\/v1\/)?users\/me\/(thread|message)s\/([\da-fA-F]+)$/;
const GMAIL_LINK =
  /^https:\/\/mail\.google\.com\/mail(?:\/u\/\d+)?\/?(\?[^#]*)?#(?:all|inbox|sent|starred|important|snoozed|spam|trash|(?:search|label|category)\/[^/?#]+)\/([\da-f]+)$/i;

function referenceKey(kind: string, id: string) {
  if ((kind === "shared-mail" || kind === "support-mail") && isRecordUuid(id))
    return `${kind}:${id.toLowerCase()}`;
  if ((kind === "gmail-thread" || kind === "gmail-message") && GMAIL_ID.test(id)) {
    return `${kind}:${id.toLowerCase()}`;
  }
  return null;
}

/** A local lookup key only. Gmail account selectors, search terms and signatures stay out. */
export function mailReference(value: string): string | null {
  if (value.length > 4096 || /[\s\\<>\p{Cc}]/u.test(value)) return null;
  const mail = /^\/mail(\?[^#]*)(?:#.*)?$/.exec(value);
  if (mail) {
    const params = new URLSearchParams(mail[1]);
    const threads = params.getAll("thread");
    const mailboxes = params.getAll("mailbox");
    if (threads.length !== 1 || mailboxes.length > 1 || params.has("supportDraft")) return null;
    if (!mailboxes.length) return referenceKey("gmail-thread", threads[0]!);
    const mailbox = mailboxes[0]?.toLowerCase();
    if (mailbox === "support" && !params.getAll("label").includes("DRAFT"))
      return referenceKey("support-mail", threads[0]!);
    return mailbox === "crm" ? referenceKey("shared-mail", threads[0]!) : null;
  }
  const crm = /^\/crm\/threads\/([\da-fA-F-]+)\/?(?:\?[^#]*)?(?:#.*)?$/.exec(value);
  if (crm) return referenceKey("shared-mail", crm[1]!);
  const api = GMAIL_PATH.exec(value);
  if (api) return referenceKey(`gmail-${api[1]}`, api[2]!);
  const gmail = GMAIL_LINK.exec(value);
  if (!gmail) return null;
  const params = new URLSearchParams(gmail[1]);
  if (["th", "permmsgid", "compose", "thread"].some((key) => params.has(key))) return null;
  return referenceKey("gmail-thread", gmail[2]!);
}

const Message = Schema.Struct({ id: Schema.String, threadId: Schema.String });
const Header = Schema.Struct({ name: Schema.String, value: Schema.String });
const Thread = Schema.Struct({
  id: Schema.String,
  messages: Schema.Array(
    Schema.Struct({
      ...Message.fields,
      labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
      payload: Schema.optionalKey(
        Schema.Struct({ headers: Schema.optionalKey(Schema.Array(Header)) }),
      ),
    }),
  ),
});

async function gmailReference(id: string, isMessage: boolean, signal: AbortSignal) {
  let threadId = id;
  if (isMessage) {
    const message = await workspaceRequest(
      {
        service: "gmail",
        path: `/gmail/v1/users/me/messages/${id}`,
        query: { format: "metadata", fields: "id,threadId" },
        signal,
      },
      Message,
    );
    signal.throwIfAborted();
    if (message.id !== id || !GMAIL_ID.test(message.threadId)) return null;
    threadId = message.threadId;
  }

  // The inbox projection also requests addresses, subjects and snippets. Only identity is needed here.
  const thread = await workspaceRequest(
    {
      service: "gmail",
      path: `/gmail/v1/users/me/threads/${threadId}`,
      query: {
        format: "metadata",
        metadataHeaders: ["Message-ID", "References"],
        fields: "id,messages(id,threadId,labelIds,payload(headers))",
      },
      signal,
    },
    Thread,
  );
  signal.throwIfAborted();
  if (thread.id !== threadId) return null;
  const seen = new Set<string>();
  const identities = [];
  let selected;
  for (const message of thread.messages) {
    if (!/^[\w-]{1,200}$/.test(message.id) || message.threadId !== threadId || seen.has(message.id))
      return null;
    seen.add(message.id);
    const identity = gmailIdentity(message);
    identities.push(identity);
    if (isMessage && message.id === id) selected = identity;
  }
  if (isMessage && !selected) return null;
  const ref = gmailThreadRef(identities, threadId);
  return ref && emailItemIds(ref, selected ? [selected] : identities).map((id) => ({ ...ref, id }));
}

async function sharedReference(id: string, support: boolean, signal: AbortSignal) {
  const mailbox = support ? (await fetchSharedAccounts(signal)).support : "crm";
  signal.throwIfAborted();
  if (!mailbox) return null;
  const thread = await fetchSharedThread(mailbox, id, signal);
  return thread.messages.length ? [sharedThreadRef({ support }, id)] : null;
}

export async function resolveMailReference(
  key: string,
  signal: AbortSignal,
): Promise<ReadonlyArray<ItemRef>> {
  signal.throwIfAborted();
  const [kind, id] = key.split(":", 2);
  if (!kind || !id || referenceKey(kind, id) !== key) return [];
  const shared = kind === "shared-mail" || kind === "support-mail";
  const current = shared ? signal : AbortSignal.any([signal, mailboxSignal()]);
  const request = shared
    ? sharedReference(id, kind === "support-mail", current)
    : gmailReference(id, kind === "gmail-message", current);
  const refs = await request.catch((error: unknown) => {
    const status = titlecatErrorStatus(error);
    const code = titlecatErrorCode(error);
    if (
      status === 403 ||
      status === 404 ||
      code === "not_connected" ||
      code === "reconnect_required" ||
      code === "missing_scope"
    )
      return null;
    throw error;
  });
  current.throwIfAborted();
  return presentRefs(refs?.map(activityItem) ?? []);
}
