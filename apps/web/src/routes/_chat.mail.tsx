import { createFileRoute } from "@tanstack/react-router";

import { searchText } from "../panther/panel/searchText";
import { MailPage } from "../panther/mail/MailPage";

interface MailSearch {
  readonly mailbox?: string | undefined;
  readonly supportDraft?: string | undefined;
  readonly label?: string | undefined;
  readonly q?: string | undefined;
  readonly thread?: string | undefined;
}

export const Route = createFileRoute("/_chat/mail")({
  validateSearch: (raw: Record<string, unknown>): MailSearch => ({
    mailbox: searchText(raw.mailbox, 254),
    supportDraft: searchText(raw.supportDraft, 100),
    label: searchText(raw.label, 200),
    q: searchText(raw.q, 1000),
    thread: searchText(raw.thread, 100),
  }),
  component: MailPage,
});
