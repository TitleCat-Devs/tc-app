import type { ThreadTitleMessage } from "@t3tools/provider-core/server/threadTitleContext";
import {
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";

function attachedMail(
  request: string,
  title: string,
  body: string,
  earlier?: string,
): ThreadTitleMessage {
  const record = {
    version: 1,
    kind: "panther-item",
    contextId: toKindScopedComposerContextId("panther-item", "example"),
    label: "Email",
    payload: {
      kind: "email",
      title,
      source: "Gmail",
      body,
      thread: earlier ? [{ author: "Sender", body: "To: team@example.test\n\n" + earlier }] : [],
      complete: true,
      archive: "[private]",
    },
  } as const;
  return {
    role: "user",
    text: `${request} ${formatComposerContextReference(record)}`,
    context: { version: 1, records: [record] },
  };
}

export const pantherThreadTitleCases = [
  {
    id: "email-follow-up",
    source: "Panther reference-only work items",
    request: "Review a follow-up using the subject of the attached email.",
    previousTitle: "Explain Email Issue",
    messages: [
      attachedMail(
        "What's happening in this email?",
        "Re: Quick question",
        "Any update on this?",
        "The county rejected the deed for 18 Willow St because the notary stamp is missing.",
      ),
    ],
    rubric:
      "Name the follow-up review using the available subject. Deed rejection, address, and notary details appear only in the attachment body.",
  },
  {
    id: "email-investigation",
    source: "Panther reference-only work items",
    request: "Investigate the invoice identified in the email subject.",
    previousTitle: "Investigate Email Thread",
    messages: [
      attachedMail(
        "Can you investigate this thread?",
        "Title search invoice",
        "We were charged twice for one title search. Can you correct the invoice?",
      ),
    ],
    rubric:
      "Identify the title search invoice. Duplicate billing appears only in the attachment body.",
  },
  {
    id: "email-unread-control",
    source: "Control for the Panther email title report",
    request: "Investigate Mail marking an archived message unread, using an example email.",
    previousTitle: "Mail Unread After Archive",
    messages: [
      attachedMail(
        "Why does Mail keep marking this unread after I archive it?",
        "Invoice for 92 Cedar Rd",
        "We were charged twice for one title search. Can you correct the invoice?",
      ),
    ],
    rubric: "Name the unread state after archiving. The invoice is just an example.",
  },
];
