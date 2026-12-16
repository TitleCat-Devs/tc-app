import * as Schema from "effect/Schema";

import { crmRequest } from "../crm/crmApi";
import {
  decodeTitlecatResponse,
  requestTitlecat,
  titlecatErrorStatus,
  type TitlecatRequestOptions,
} from "../titlecat/titlecatAdmin";
import type { SharedMailbox } from "./sharedMail";

const Addresses = Schema.Array(Schema.String);
const NullableString = Schema.NullOr(Schema.String);

const SharedAccounts = Schema.Struct({
  accounts: Addresses,
  support: NullableString,
});
export type SharedAccounts = typeof SharedAccounts.Type;

const MessageFields = {
  id: Schema.String,
  from: Schema.String,
  to: Schema.String,
  cc: Schema.String,
  reply_to: Schema.String,
  direction: Schema.optionalKey(Schema.Literals(["inbound", "outbound"])),
  support_aliases: Schema.optionalKey(Addresses),
  can_reply: Schema.optionalKey(Schema.Boolean),
  subject: NullableString,
  snippet: Schema.String,
  date: Schema.Number,
  mailboxes: Schema.optionalKey(Addresses),
};
const SharedMessage = Schema.Struct({
  ...MessageFields,
  body: Schema.optionalKey(Schema.String),
  truncated: Schema.optionalKey(Schema.Boolean),
  files: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type SharedMessage = typeof SharedMessage.Type;

const SupportCase = Schema.Struct({
  id: Schema.String,
  ownerId: NullableString,
  mine: Schema.Boolean,
  status: Schema.Literals(["needs_review", "needs_reply", "waiting", "resolved"]),
  awaitingTriageSince: Schema.optionalKey(NullableString),
  lastOutboundAt: Schema.optionalKey(NullableString),
  deliveryIssueAt: Schema.optionalKey(NullableString),
  resolvedAt: Schema.optionalKey(NullableString),
  nextActionDue: Schema.optionalKey(NullableString),
  companyId: Schema.optionalKey(NullableString),
  companyName: Schema.optionalKey(NullableString),
  issueIds: Schema.optionalKey(Schema.Array(Schema.String)),
  issues: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ id: Schema.String, identifier: NullableString, title: Schema.String }),
    ),
  ),
  lastKitAction: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ action: Schema.String, occurredAt: Schema.String })),
  ),
  deliveryPending: Schema.optionalKey(Schema.Boolean),
  reservedMessageIds: Schema.optionalKey(Schema.Array(Schema.String)),
  kitReplyNote: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        caseId: Schema.String,
        version: Schema.Int,
        createdAt: Schema.String,
        body: Schema.String,
      }),
    ),
  ),
  version: Schema.Number,
});
export type SupportCase = typeof SupportCase.Type;

const SharedRow = Schema.Struct({
  ...MessageFields,
  count: Schema.Number,
  attachments: Schema.optionalKey(Schema.Boolean),
  draft: Schema.Boolean,
  case: Schema.optionalKey(SupportCase),
});
export type SharedRow = typeof SharedRow.Type;

const SharedList = Schema.Struct({
  available: Schema.optionalKey(Schema.Boolean),
  account: Schema.Struct({ email: Schema.String, can_compose: Schema.Boolean }),
  threads: Schema.Array(SharedRow),
  next_page: Schema.String,
});

const ReplyDraft = Schema.Struct({
  id: Schema.String,
  replyToActivityId: Schema.optionalKey(NullableString),
  subject: NullableString,
  updatedAt: Schema.String,
  pending: Schema.Boolean,
});
export type ReplyDraft = typeof ReplyDraft.Type;

const SharedThread = Schema.Struct({
  id: Schema.String,
  messages: Schema.Array(SharedMessage),
  next_page: Schema.String,
  case: Schema.optionalKey(SupportCase),
  replyDrafts: Schema.optionalKey(Schema.Array(ReplyDraft)),
});

const SharedBody = Schema.Struct({
  body: Schema.String,
  html: Schema.optionalKey(Schema.String),
  truncated: Schema.Boolean,
  attachments: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      size: Schema.Number,
      url: NullableString,
      contentId: Schema.optionalKey(Schema.String),
      image: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type SharedBody = typeof SharedBody.Type;

const SupportDraft = Schema.Struct({
  id: Schema.String,
  revision: Schema.String,
  editable: Schema.Boolean,
  to: Schema.String,
  cc: Schema.String,
  bcc: Schema.String,
  subject: Schema.String,
  body: Schema.String,
  html: NullableString,
  reply_to: NullableString,
  thread_id: NullableString,
  files: Schema.Array(Schema.String),
  attachments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        size: Schema.NullOr(Schema.Number),
      }),
    ),
  ),
  pending_attempt: NullableString,
});
export type SupportDraft = typeof SupportDraft.Type;

const SupportReceipt = Schema.Struct({
  sent: Schema.Boolean,
  state: Schema.Literals(["sent", "unconfirmed", "rejected"]),
  message: Schema.optionalKey(NullableString),
  thread_changed: Schema.optionalKey(Schema.Boolean),
  pending_attempt: Schema.optionalKey(NullableString),
});
export type SupportReceipt = typeof SupportReceipt.Type;

function mailId(id: string) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) {
    throw new Error("This mail link is invalid.");
  }
  return id;
}

export function fetchSharedAccounts(
  signal: AbortSignal,
  priority?: TitlecatRequestOptions["priority"],
) {
  return crmRequest("GET", "/shared-mail/accounts", SharedAccounts, { signal, priority });
}

export async function fetchSharedMail(
  account: SharedMailbox,
  signal: AbortSignal,
  page?: string,
  priority?: TitlecatRequestOptions["priority"],
) {
  const { mailbox, folder, search } = account;
  const list =
    folder === "drafts"
      ? await supportRequest("", SharedList, {
          signal,
          query: page ? { page } : {},
          ...(priority ? { priority } : {}),
        })
      : await crmRequest("GET", "/shared-mail/threads", SharedList, {
          query: { mailbox, folder, search: search || undefined, page },
          signal,
          priority,
        }).catch((error: unknown) => {
          if (titlecatErrorStatus(error) === 422 && !page) {
            if (mailbox === "crm") {
              throw new Error(
                "All CRM mail is unavailable. Select a teammate to see their CRM mail.",
              );
            }
            if (!account.support && (folder === "inbox" || folder === "sent")) {
              throw new Error(
                "This server can’t filter a teammate’s CRM mail yet. Choose All to see incoming and sent messages together.",
              );
            }
            if (account.support && folder === "inbox") {
              throw new Error(
                "The Support inbox is unavailable. Open All mail to see incoming and sent messages together.",
              );
            }
          }
          throw error;
        });
  if (list.available === false) {
    throw new Error("This mailbox is unavailable. Refresh access or choose another mailbox.");
  }
  if (
    list.account.email !== mailbox ||
    list.threads.some(
      (row) =>
        row.draft !== (folder === "drafts") ||
        (row.direction === "inbound" && folder === "sent") ||
        (row.direction === "outbound" && folder === "inbox"),
    )
  ) {
    throw new Error("The server returned a different mailbox. Refresh and try again.");
  }
  return { ...list, fetchedAt: Date.now() };
}

export async function fetchSharedThread(
  mailbox: string,
  threadId: string,
  signal: AbortSignal,
  page?: string,
  include?: "text",
  priority?: TitlecatRequestOptions["priority"],
) {
  const result = await crmRequest("GET", `/shared-mail/threads/${mailId(threadId)}`, SharedThread, {
    query: { mailbox, page, include },
    signal,
    priority,
  });
  if (result.id !== threadId) throw new Error("This conversation is unavailable.");
  return result;
}

export async function fetchSharedBody(
  mailbox: string,
  messageId: string,
  signal: AbortSignal,
  include?: "html",
  priority?: TitlecatRequestOptions["priority"],
) {
  return crmRequest("GET", `/shared-mail/messages/${mailId(messageId)}`, SharedBody, {
    query: { mailbox, include },
    signal,
    priority,
  });
}

const SharedImage = Schema.Struct({
  image: Schema.String.check(Schema.isPattern(/^data:image\/(?:png|jpeg|gif|webp|avif);base64,/)),
});

export type MailImageSource = "activity" | { readonly mailbox: string };

export async function fetchSharedImage(
  source: MailImageSource,
  messageId: string,
  image: string,
  signal: AbortSignal,
) {
  const result = await crmRequest(
    "GET",
    source === "activity"
      ? `/activities/${mailId(messageId)}`
      : `/shared-mail/messages/${mailId(messageId)}`,
    SharedImage,
    {
      query: source === "activity" ? { image } : { mailbox: source.mailbox, image },
      signal,
      priority: "interactive",
    },
  );
  return result.image;
}

async function supportRequest<A>(
  path: string,
  schema: Schema.Codec<A>,
  options: TitlecatRequestOptions,
) {
  const data = await requestTitlecat<unknown>(`/api/support-mail/drafts${path}`, options);
  return decodeTitlecatResponse(schema, data, "Support");
}

async function supportDraft(id: string, options: TitlecatRequestOptions) {
  const draft = await supportRequest(`/${mailId(id)}`, SupportDraft, options);
  if (
    draft.id !== id ||
    !/^[1-9]\d*$/.test(draft.revision) ||
    !Number.isSafeInteger(Number(draft.revision))
  ) {
    throw new Error("This draft could not be verified. Reopen it before sending.");
  }
  return draft;
}

export function fetchSupportDraft(id: string, signal: AbortSignal) {
  return supportDraft(id, { signal });
}

export interface SupportFields {
  readonly to: string;
  readonly cc: string;
  readonly bcc: string;
  readonly subject: string;
  readonly body: string;
}

export type SupportSave = Omit<SupportFields, "body"> & {
  readonly requestId: string;
  readonly files?: readonly { readonly name: string; readonly data: string }[];
} & (
    | {
        readonly version: number;
        readonly bodyText: string;
        readonly retainedAttachmentIds?: readonly string[];
      }
    | {
        readonly body: string;
        readonly sourceActivityId?: string;
        readonly contextActivityId?: string;
      }
  );

export function saveSupportDraft(id: string, body: SupportSave) {
  return supportDraft(id, { method: "PUT", body });
}

const Discarded = Schema.Struct({ discarded: Schema.Literal(true) });

export async function discardSupportDraft(id: string, version: number) {
  return supportRequest(`/${mailId(id)}/discard`, Discarded, { method: "POST", body: { version } });
}

export interface SupportAttempt {
  readonly attemptId: string;
  readonly version: number;
}

export async function sendSupportDraft(
  id: string,
  attempt: SupportAttempt,
  reviewedIds: readonly string[] | null,
) {
  return supportRequest(`/${mailId(id)}/send`, SupportReceipt, {
    method: "POST",
    body: { ...attempt, approved: true, acknowledgedMessage: reviewedIds },
  });
}

export async function checkSupportDelivery(id: string, attempt: SupportAttempt) {
  return supportRequest(`/${mailId(id)}/reconcile`, SupportReceipt, {
    method: "POST",
    body: attempt,
  });
}
