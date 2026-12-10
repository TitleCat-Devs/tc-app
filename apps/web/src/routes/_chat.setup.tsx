import { createFileRoute } from "@tanstack/react-router";

import { PantherSetup } from "../panther/connections/PantherSetup";

export const Route = createFileRoute("/_chat/setup")({ component: PantherSetup });
