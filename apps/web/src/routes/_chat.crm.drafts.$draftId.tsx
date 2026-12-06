import { createFileRoute } from "@tanstack/react-router";

import { CrmDraftPage } from "../panther/crm/CrmDraftPage";

export const Route = createFileRoute("/_chat/crm/drafts/$draftId")({
  component: CrmDraftPage,
});
