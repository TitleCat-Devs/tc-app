import { createFileRoute } from "@tanstack/react-router";

import { AccountsSettings } from "../panther/connections/AccountsSettings";

export const Route = createFileRoute("/_chat/settings/accounts")({ component: AccountsSettings });
