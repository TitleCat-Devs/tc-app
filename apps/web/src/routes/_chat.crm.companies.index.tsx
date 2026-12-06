import { createFileRoute } from "@tanstack/react-router";

import { CrmCompaniesPage } from "../panther/crm/CrmRecordLists";

export interface CrmSearch {
  readonly q?: string | undefined;
}

// The router JSON-parses search values, so an all-digit query arrives as a number.
export const Route = createFileRoute("/_chat/crm/companies/")({
  validateSearch: (raw: Record<string, unknown>): CrmSearch => {
    const q = typeof raw.q === "string" || typeof raw.q === "number" ? String(raw.q).trim() : "";
    return { q: q.length > 0 && q.length <= 160 ? q : undefined };
  },
  component: CrmCompaniesPage,
});
