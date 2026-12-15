import type { AppRouter } from "../../router";
import { resolveThreadRouteTarget } from "../../threadRoutes";
import { chromeSidePanel } from "./runtime";

export async function restoreChromePanelThread(router: AppRouter) {
  const chrome = chromeSidePanel();
  if (!chrome) return;
  const { id } = await chrome.windows.getCurrent();
  if (id === undefined) return;
  const key = `pantherPanelThread:${id}`;
  if (router.history.location.pathname === "/") {
    const saved = (await chrome.storage.session.get(key))[key];
    if (typeof saved === "string" && /^\/[^/?#]+\/[^/?#]+$/.test(saved)) {
      router.history.replace(saved);
    }
  }
  router.subscribe("onResolved", ({ toLocation }) => {
    const params = router.state.matches.at(-1)?.params;
    if (
      params &&
      ("draftId" in params || "threadId" in params) &&
      resolveThreadRouteTarget(params)
    ) {
      void chrome.storage.session.set({ [key]: toLocation.pathname }).catch(() => undefined);
    }
  });
}
