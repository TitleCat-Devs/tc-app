import { createFileRoute } from "@tanstack/react-router";

import { TitlecatSitePage } from "../panther/titlecat-site/TitlecatSitePage";

export const Route = createFileRoute("/_chat/titlecat")({
  component: TitlecatSitePage,
});
