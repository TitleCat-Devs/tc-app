import { createFileRoute } from "@tanstack/react-router";

import { CrmIssuesPage } from "../panther/crm/CrmIssuesPage";
import { parseCrmIssueSearch } from "../panther/crm/crmModel";

export const Route = createFileRoute("/_chat/crm/")({
  validateSearch: parseCrmIssueSearch,
  component: CrmIssuesPage,
});
