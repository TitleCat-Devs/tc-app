import { createFileRoute } from "@tanstack/react-router";

import { CrmProjectsPage } from "../panther/crm/CrmRecordLists";

export const Route = createFileRoute("/_chat/crm/projects/")({
  component: CrmProjectsPage,
});
