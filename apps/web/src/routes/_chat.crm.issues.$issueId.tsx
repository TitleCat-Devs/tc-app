import { createFileRoute } from "@tanstack/react-router";

import { CrmIssuePage } from "../panther/crm/CrmIssuePage";

export const Route = createFileRoute("/_chat/crm/issues/$issueId")({
  component: CrmIssuePage,
});
