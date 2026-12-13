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
  let last = "";
  const update = () => {
    const rect = node.getBoundingClientRect();
    const modal = Array.from(
      document.querySelectorAll(
        '[role="menu"]:not([hidden]),[role="dialog"]:not([hidden]),[role="alertdialog"]:not([hidden])',
      ),
    ).findLast((element) => !element.closest('[inert], [aria-hidden="true"]'));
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
  const stopSize = observeResize(node, update);
  const position = new IntersectionObserver(update);
  position.observe(node);
  const overlays = new MutationObserver(update);
  overlays.observe(document.body, { childList: true });
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    overlays.observe(parent, {
      attributes: true,
      attributeFilter: ["inert", "aria-hidden", "class", "style"],
      childList: parent === document.body,
    });
  }
  window.addEventListener("resize", update);
  document.addEventListener("transitionend", update);
  update();
  return () => {
    overlays.disconnect();
    stopSize();
    position.disconnect();
    window.removeEventListener("resize", update);
    document.removeEventListener("transitionend", update);
    send({ type: "place", bounds: null });
  };
}

export function useWorkBrowser(bridge: WorkBrowserBridge, login: string | null, setup: boolean) {
  const host = usePantherPanelHost();
  const active = host?.active ?? true;
  const environment = host?.environmentId;
  const [settings, setSettings] = useState(false);
  const [id] = useState(randomUUID);
  const [state, setState] = useState<WorkBrowserState | null>(null);
  const [failed, setFailed] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const started = useRef(false);
  const rowAction = useRef<((request: WorkBrowserCommitment) => void) | null>(null);
  const [configured, setConfigured] = useOnePasswordSetup(login);
  const rememberSetup = useStableCallback((ready: boolean | null) => {
    if (login && ready !== null && ready !== configured && login === titlecatSessionId())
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the native view aligned to the active panel across sidebar and layout changes
  useLayoutEffect(() => {
    if (!active) return;
    const node = viewport.current;
    if (!node) return;
    let current = true;
    let unplace: (() => void) | undefined;
    let unsubscribe: (() => void) | undefined;
    void bridge
      .send(id, { type: "attach", login, ...(setup && { setup: true }) })
      .then((ok) => {
        if (!current) return;
        if (!ok) {
          setFailed(true);
          return;
        }
        const open = (action: WorkBrowserAction) => {
          setSettings(false);
          void bridge
            .send(id, action)
            .then((ok) => {
              if (current && !ok) setFailed(true);
            })
            .catch(() => {
              if (current) setFailed(true);
            });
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
      unsubscribe?.();
      unplace?.();
    };
  }, [active, bridge, id, login, settings, environment, setup]);
  const send = (action: WorkBrowserAction) => {
    if (!active) return;
    void bridge.send(id, action).then(
      (ok) => {
        if (!ok) setFailed(true);
      },
      () => setFailed(true),
    );
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus the address bar when a blank tab first becomes visible
  useLayoutEffect(() => {
    if (
      active &&
      !setup &&
      !settings &&
      state?.active &&
      state.address === "" &&
      !state.popup &&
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
  return { state, failed, send, input, focus, viewport, rowAction, settings, setSettings };
}
