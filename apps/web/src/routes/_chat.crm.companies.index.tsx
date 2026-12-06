import { createFileRoute } from "@tanstack/react-router";

import { CrmCompaniesPage } from "../panther/crm/CrmRecordLists";
import { parseCrmListSearch } from "../panther/crm/crmModel";

export const Route = createFileRoute("/_chat/crm/companies/")({
  validateSearch: parseCrmListSearch,
  component: CrmCompaniesPage,
});
