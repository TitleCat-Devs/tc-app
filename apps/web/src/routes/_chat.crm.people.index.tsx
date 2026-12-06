import { createFileRoute } from "@tanstack/react-router";

import { CrmPeoplePage } from "../panther/crm/CrmRecordLists";
import { parseCrmListSearch } from "../panther/crm/crmModel";

export const Route = createFileRoute("/_chat/crm/people/")({
  validateSearch: parseCrmListSearch,
  component: CrmPeoplePage,
});
