import { createFileRoute } from "@tanstack/react-router";

import { CrmPersonPage } from "../panther/crm/CrmRecordPages";

export const Route = createFileRoute("/_chat/crm/people/$personId")({
  component: CrmPersonPage,
});
