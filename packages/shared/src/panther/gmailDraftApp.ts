import * as Schema from "effect/Schema";

export const PANTHER_GMAIL_DRAFT_TOOL = "panther_gmail_draft";
export const PANTHER_GMAIL_DRAFT_RESOURCE = "ui://panther/gmail-draft-v1.html";

export const GmailDraftId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,200}$/));

export const GmailDraftAppResult = Schema.Struct({
  draftId: GmailDraftId,
  revision: GmailDraftId,
  mailbox: Schema.String.check(Schema.isPattern(/^[^\s@<>]+@[^\s@<>]+$/)),
  url: Schema.String,
});
