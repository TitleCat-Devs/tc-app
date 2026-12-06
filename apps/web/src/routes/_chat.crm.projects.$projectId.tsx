import { createFileRoute } from "@tanstack/react-router";

import { CrmProjectPage } from "../panther/crm/CrmRecordPages";

export const Route = createFileRoute("/_chat/crm/projects/$projectId")({
  component: CrmProjectPage,
});
