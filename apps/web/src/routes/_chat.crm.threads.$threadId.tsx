import { createFileRoute } from "@tanstack/react-router";

import { CrmThreadPage } from "../panther/crm/CrmRecordPages";

export const Route = createFileRoute("/_chat/crm/threads/$threadId")({
  component: CrmThreadPage,
});
