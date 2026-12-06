import { createFileRoute } from "@tanstack/react-router";

import { TitlecatCallbackPage } from "../panther/TitlecatCallbackPage";

export const Route = createFileRoute("/_chat/titlecat-callback")({
  component: TitlecatCallbackPage,
});
