import type { WorkTab } from "./tabApi.ts";
import { canRead, webAddress } from "./policy.ts";

export function titlecatTab(
  tabs: ReadonlyMap<number, WorkTab>,
  recent: number | null,
  target: URL,
  exact: boolean,
) {
  const matches = (candidate: WorkTab) => {
    const wc = candidate.view.webContents;
    if (wc.isDestroyed()) return false;
    const current = webAddress(candidate.pending || wc.getURL());
    return current?.origin === target.origin && (!exact || current.href === target.href);
  };
  const previous = recent === null ? null : tabs.get(recent);
  return previous && matches(previous) ? previous : Array.from(tabs.values()).find(matches);
}

export function observeTab(
  tab: WorkTab,
  {
    send,
    changed,
    committed,
    update,
    close,
  }: {
    send: (event: string, args: unknown[]) => void;
    changed: () => void;
    committed: () => void;
    update: (state: "loading" | "complete") => void;
    close: () => void;
  },
) {
  const wc = tab.view.webContents;
  const id = wc.id;
  const navigation = (event: string, destination: string) => {
    if (!canRead("1Password", destination)) return;
    send("webNavigation." + event, [
      // oxlint-disable-next-line effecttsgo/global-date -- Chrome navigation events carry wall-clock milliseconds.
      { url: destination, frameId: 0, parentFrameId: -1, tabId: id, timeStamp: Date.now() },
    ]);
  };
  wc.on("did-start-navigation", (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    tab.pending = event.url;
    tab.failure = null;
    navigation("onBeforeNavigate", event.url);
    update("loading");
  });
  wc.on("did-navigate", (_event, target) => {
    committed();
    tab.pending = "";
    navigation("onCommitted", target);
    changed();
  });
  wc.on("did-navigate-in-page", (_event, _url, main) => {
    if (main) changed();
  });
  wc.on("dom-ready", () => navigation("onDOMContentLoaded", wc.getURL()));
  wc.on("did-stop-loading", () => {
    tab.pending = "";
    navigation("onCompleted", wc.getURL());
    update("complete");
  });
  wc.on("did-fail-load", (_event, code, _reason, _target, main) => {
    if (!main || code === -3) return;
    tab.pending = "";
    tab.failure = "Couldn’t load this page. Check the address and try again.";
    changed();
  });
  wc.on("render-process-gone", () => {
    tab.failure = "This tab stopped responding. Reload the page to try again.";
    changed();
  });
  wc.on("page-title-updated", changed);
  wc.on("destroyed", () => close());
}
