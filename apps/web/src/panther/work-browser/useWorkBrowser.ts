import type {
  WorkBrowserAction,
  WorkBrowserBridge,
  WorkBrowserCommitment,
  WorkBrowserState,
} from "@t3tools/contracts";
import { observeResize } from "../../lib/observeResize";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useLayoutEffect, useRef, useState } from "react";
import { randomUUID } from "../../lib/utils";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { useOnePasswordSetup } from "./onePasswordSetup";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { receiveWorkSites, selectTitlecatSite } from "./workSite";
import { titlecatSiteUrl } from "../records/recordLinks";

// A native child view is always above the DOM. Remove it while an app menu or modal owns the space.
function placeView(node: HTMLDivElement, send: (action: WorkBrowserAction) => void) {
  const document = node.ownerDocument;
  let last = "";
  let disposed = false;
  let observedOverlay: Element | undefined;
  const update = () => {
    if (disposed) return;
    const rect = node.getBoundingClientRect();
    const modal = Array.from(
      document.querySelectorAll(
        '[role="menu"]:not([hidden]),[role="dialog"]:not([hidden]),[role="alertdialog"]:not([hidden])',
      ),
    ).findLast(
      (element) =>
        !element.closest('[inert], [hidden], [aria-hidden="true"]') &&
        element.checkVisibility({ visibilityProperty: true }),
    );
    if (modal !== observedOverlay) {
      activeOverlay.disconnect();
      observedOverlay = modal;
      // Disconnected top-layer popovers cannot bubble their closing toggle.
      for (let element = modal; element; element = element.parentElement ?? undefined) {
        activeOverlay.observe(element, {
          childList: true,
          attributes: true,
          attributeFilter: ["hidden", "inert", "aria-hidden", "role", "popover"],
        });
      }
    }
    const visible =
      node.isConnected &&
      node.checkVisibility({ visibilityProperty: true }) &&
      !node.closest("[inert]") &&
      (!modal || modal.contains(node));
    const bounds =
      visible && rect.width && rect.height
        ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        : null;
    const encoded = JSON.stringify(bounds);
    if (last === encoded) return;
    last = encoded;
    send({ type: "place", bounds });
  };
  const activeOverlay = new MutationObserver(update);
  const stopSize = observeResize(node, update);
  // Top-layer popovers can open inside the app root without mounting a body portal.
  const topLayer = (event: Event) => {
    if (event.target instanceof Element && event.target.matches("[popover], dialog"))
      queueMicrotask(update);
  };
  document.addEventListener("beforetoggle", topLayer, true);
  const position = new IntersectionObserver(update);
  position.observe(node);
  const overlays = new MutationObserver(update);
  // Base UI can reuse a portal and open a nested menu without adding a body child.
  // Leave the large, constantly updating chat subtree out of this observation.
  const observePortals = () => {
    overlays.disconnect();
    const attributeFilter = [
      "hidden",
      "inert",
      "aria-hidden",
      "class",
      "style",
      "role",
      "data-open",
      "data-closed",
    ];
    for (const portal of document.body.children) {
      if (portal.id !== "root")
        overlays.observe(portal, {
          attributes: true,
          attributeFilter,
          childList: true,
          subtree: true,
        });
    }
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (parent.parentElement === document.body && parent.id !== "root") continue;
      overlays.observe(parent, { attributes: true, attributeFilter });
    }
    update();
  };
  const portals = new MutationObserver(observePortals);
  portals.observe(document.body, { childList: true });
  observePortals();
  window.addEventListener("resize", update);
  document.addEventListener("transitionend", update);
  return () => {
    disposed = true;
    portals.disconnect();
    overlays.disconnect();
    activeOverlay.disconnect();
    stopSize();
    position.disconnect();
    window.removeEventListener("resize", update);
    document.removeEventListener("transitionend", update);
    document.removeEventListener("beforetoggle", topLayer, true);
    send({ type: "place", bounds: null });
  };
}

// Attaching the current owner asks Electron for a fresh snapshot without navigating its tab.
function snapshotRequest(profile: string, setup: boolean): WorkBrowserAction {
  return { type: "attach", login: profile, ...(setup && { setup: true }) };
}

export function useWorkBrowser(
  bridge: WorkBrowserBridge,
  login: string,
  profile: string,
  setup: boolean,
) {
  const host = usePantherPanelHost();
  const active = host?.active ?? true;
  const environment = host?.environmentId;
  const [settings, setSettings] = useState(false);
  const [id] = useState(randomUUID);
  const [state, setState] = useState<WorkBrowserState | null>(null);
  const [failed, setFailed] = useState(false);
  const [resumeSetup, setResumeSetup] = useState(false);
  const commands = useRef(0);
  const viewport = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const closingTab = useRef<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const started = useRef(false);
  const rowAction = useRef<((request: WorkBrowserCommitment) => void) | null>(null);
  const [configured, setConfigured] = useOnePasswordSetup(profile);
  const rememberSetup = useStableCallback((ready: boolean | null) => {
    if (ready !== null && ready !== configured && login === titlecatSessionId())
      setConfigured(ready);
  });
  const titlecat =
    active && !settings && !setup && environment && state && titlecatSiteUrl(state.address)
      ? environment
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the rail in sync with native tab changes without persisting an address
  useLayoutEffect(() => {
    if (!titlecat) return;
    selectTitlecatSite(titlecat);
    return () => selectTitlecatSite(null);
  }, [titlecat]);
  const focus = useStableCallback(() => {
    input.current?.focus();
    input.current?.select();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop owns tabs and drops the profile when the panel closes or the employee changes
  useLayoutEffect(() => {
    const detach = () => {
      void bridge.send(id, { type: "detach" }).catch(() => {});
    };
    const unsubscribe = bridge.subscribe(
      id,
      (next) => {
        rememberSetup(next.onePasswordReady);
        setState(next);
        setFailed(false);
      },
      focus,
      (request) => rowAction.current?.(request),
    );
    const stop = onTitlecatSessionReset(detach);
    return () => {
      unsubscribe();
      stop();
      detach();
    };
  }, [bridge, id, focus, rememberSetup]);

  const send = useStableCallback((action: WorkBrowserAction) => {
    if (!active || titlecatSessionId() !== login) return;
    if (
      action.type === "close" &&
      state &&
      state.tabs.length > 1 &&
      tabs.current?.matches(":focus-within")
    )
      closingTab.current = action.tab;
    const command = ++commands.current;
    setResumeSetup(false);
    void bridge.send(id, action).then(
      (result) => {
        if (command !== commands.current) return;
        setFailed(result === false);
        if (action.type === "setup" && (result === "stale" || result === "cancelled"))
          setResumeSetup(true);
      },
      () => {
        if (command === commands.current) setFailed(true);
      },
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the native view aligned to the active panel across sidebar and layout changes
  useLayoutEffect(() => {
    if (!active || titlecatSessionId() !== login) return;
    const node = viewport.current;
    if (!node) return;
    let current = true;
    let unplace: (() => void) | undefined;
    let unsubscribe: (() => void) | undefined;
    void bridge
      .send(id, snapshotRequest(profile, setup))
      .then((ok) => {
        if (!current) return;
        if (ok !== true) {
          setFailed(true);
          return;
        }
        const open = (action: WorkBrowserAction) => {
          setSettings(false);
          send(action);
        };
        if (setup && !started.current) {
          started.current = true;
          open({ type: "setup" });
        } else if (environment && !setup) {
          unsubscribe = receiveWorkSites(environment, login, open);
        }
        if (settings) return;
        unplace = placeView(node, (action) => {
          void bridge.send(id, action).catch(() => {});
        });
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
      if (!settings) commands.current++;
      unsubscribe?.();
      unplace?.();
    };
  }, [active, bridge, id, login, profile, settings, environment, setup, send]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Electron chooses the next tab asynchronously when the focused tab closes
  useLayoutEffect(() => {
    if (closingTab.current === null || state?.tabs.some((tab) => tab.id === closingTab.current))
      return;
    closingTab.current = null;
    const strip = tabs.current;
    if (active && strip && strip.ownerDocument.activeElement === strip.ownerDocument.body)
      strip.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
  }, [active, state?.tabs]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus the address bar when a blank tab first becomes visible
  useLayoutEffect(() => {
    if (
      active &&
      !setup &&
      !settings &&
      state?.active &&
      state.address === "" &&
      !state.popup &&
      !tabs.current?.querySelector(":focus-visible") &&
      !input.current?.closest("[inert]")
    )
      focus();
  }, [active, setup, settings, state?.active, state?.address, state?.popup, focus]);

  const popup = state?.popup;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native popup views sit above the DOM and can't see outside clicks or Escape in the toolbar
  useLayoutEffect(() => {
    if (!active || !popup) return;
    const dismiss = () => {
      void bridge.send(id, { type: "dismiss" }).catch(() => {});
    };
    const click = (event: PointerEvent) => {
      if (!(event.target instanceof Element && event.target.closest("[data-browser-extension]")))
        dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
    };
    document.addEventListener("pointerdown", click, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", click, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [active, popup, bridge, id]);
  return {
    state,
    failed,
    resumeSetup,
    send,
    input,
    focus,
    tabs,
    viewport,
    rowAction,
    settings,
    refreshSettings: () => send(snapshotRequest(profile, setup)),
    setSettings,
  };
}
