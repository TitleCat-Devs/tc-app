import { createFileRoute } from "@tanstack/react-router";

import { parseCrmCompanySearch } from "../panther/crm/crmModel";
import { CrmCompanyPage } from "../panther/crm/CrmRecordPages";

export const Route = createFileRoute("/_chat/crm/companies/$companyId")({
  validateSearch: parseCrmCompanySearch,
  component: CrmCompanyPage,
});
