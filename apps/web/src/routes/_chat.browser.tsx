import { createFileRoute } from "@tanstack/react-router";

import { HomePage } from "../panther/home/HomePage";

export const Route = createFileRoute("/_chat/browser")({
  component: HomePage,
});
