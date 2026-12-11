import { createFileRoute } from "@tanstack/react-router";

import { TeamFeedPage } from "../panther/team/TeamFeedPage";

export const Route = createFileRoute("/_chat/crm/teams/$companyId")({
  component: TeamFeedPage,
});
