import { createFileRoute } from "@tanstack/react-router";

import { CrmCompanyPage } from "../panther/crm/CrmRecordPages";

export const Route = createFileRoute("/_chat/crm/companies/$companyId")({
  component: CrmCompanyPage,
});
