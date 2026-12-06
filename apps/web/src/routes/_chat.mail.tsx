import { createFileRoute } from "@tanstack/react-router";

import { MailPage } from "../panther/mail/MailPage";

export const Route = createFileRoute("/_chat/mail")({
  component: MailPage,
});
