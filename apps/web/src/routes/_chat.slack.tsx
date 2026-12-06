import { createFileRoute } from "@tanstack/react-router";

import { SlackPage } from "../panther/slack/SlackPage";

export const Route = createFileRoute("/_chat/slack")({
  component: SlackPage,
});
