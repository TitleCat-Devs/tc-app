import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import type { AppRouter } from "../../router";
import { resolveThreadRouteTarget } from "../../threadRoutes";
import { chromeSidePanel, chromeTabThreadKey, isChromeTabThread } from "./runtime";

type ChromeExtension = NonNullable<ReturnType<typeof chromeSidePanel>>;

export async function readChromeTabThread(chrome: ChromeExtension, tabId: number) {
  const key = chromeTabThreadKey(tabId);
  const thread = (await chrome.storage.session.get(key))[key];
  if (!isChromeTabThread(thread)) return null;
  const drafts = useComposerDraftStore.getState();
  const draftId = thread.draftId as DraftId | undefined;
  const draft = draftId ? drafts.getDraftSession(draftId) : null;
  if (
    draftId &&
    draft &&
    !draft.promotedTo &&
    draft.environmentId === thread.environmentId &&
    draft.threadId === thread.threadId
  ) {
    return `/draft/${encodeURIComponent(draftId)}`;
  }
  const ref =
    draft?.promotedTo ?? (draftId ? drafts.getPromotedDraftRedirect(draftId) : null) ?? thread;
  return `/${encodeURIComponent(ref.environmentId)}/${encodeURIComponent(ref.threadId)}`;
}

export async function restoreChromePanelThread(router: AppRouter) {
  const chrome = chromeSidePanel();
  if (!chrome) return;
  const { id } = await chrome.windows.getCurrent();
  if (id === undefined) return;
  const key = `pantherPanelThread:${id}`;
  if (router.history.location.pathname === "/") {
    const [active, history] = await Promise.all([
      chrome.tabs?.query({ active: true, windowId: id }).catch(() => undefined),
      chrome.storage.session.get(key),
    ]);
    const tabId = active?.[0]?.id;
    const linked =
      tabId === undefined ? null : await readChromeTabThread(chrome, tabId).catch(() => null);
    const saved = history[key];
    if (linked) router.history.replace(linked);
    else if (typeof saved === "string" && /^\/[^/?#]+\/[^/?#]+$/.test(saved)) {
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
