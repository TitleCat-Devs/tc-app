import { createFileRoute } from "@tanstack/react-router";

import { MailPage } from "../panther/mail/MailPage";

export interface MailSearch {
  readonly label?: string | undefined;
  readonly q?: string | undefined;
  readonly thread?: string | undefined;
}

// The router JSON-parses search values, so an all-digit thread ID or query arrives as a number.
function searchText(value: unknown, max: number) {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value).trim();
  return text.length > 0 && text.length <= max ? text : undefined;
}

export const Route = createFileRoute("/_chat/mail")({
  validateSearch: (raw: Record<string, unknown>): MailSearch => ({
    label: searchText(raw.label, 200),
    q: searchText(raw.q, 1000),
    thread: searchText(raw.thread, 100),
  }),
  component: MailPage,
});
