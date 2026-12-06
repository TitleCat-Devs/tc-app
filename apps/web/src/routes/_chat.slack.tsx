import { createFileRoute } from "@tanstack/react-router";

import { SlackPage } from "../panther/slack/SlackPage";
import { parseSlackSearch } from "../panther/slack/slackRoute";

export const Route = createFileRoute("/_chat/slack")({
  validateSearch: parseSlackSearch,
  component: SlackPage,
});
