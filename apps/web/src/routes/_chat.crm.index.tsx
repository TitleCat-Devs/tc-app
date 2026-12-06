import { createFileRoute } from "@tanstack/react-router";

import { CrmIssuesPage } from "../panther/crm/CrmIssuesPage";

export interface CrmIssuesSearch {
  /** A saved CRM view's id; absent shows "My issues". */
  readonly view?: string | undefined;
}

export const Route = createFileRoute("/_chat/crm/")({
  validateSearch: (raw: Record<string, unknown>): CrmIssuesSearch => ({
    view: typeof raw.view === "string" && /^[0-9a-f-]{36}$/i.test(raw.view) ? raw.view : undefined,
  }),
  component: CrmIssuesPage,
});
