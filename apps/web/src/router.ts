import { createRouter, RouterHistory } from "@tanstack/react-router";

import { observeNavigationBlockers } from "./lib/navigationBlockers";
import type { PantherRouterContext } from "./panther/connections/PantherAccess";
import { routeTree } from "./routeTree.gen";

export function getRouter(history: RouterHistory, context: PantherRouterContext = {}) {
  return createRouter({
    routeTree,
    history: observeNavigationBlockers(history),
    context,
    defaultPreload: "intent",
  });
}

export type AppRouter = ReturnType<typeof getRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
