import { useNavigate } from "@tanstack/react-router";
import { HeadphonesIcon } from "lucide-react";
import { useEffect } from "react";

import { useBrowserSurfaceStore } from "../../browser/browserSurfaceStore";
import { toastManager } from "../../components/ui/toast";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useRightPanelStore } from "../../rightPanelStore";
import { connectionReady, useConnections } from "../connections/connections";
import { useDesktopLogins } from "../connections/slackSignIn";
import { defaultPantherSurfaceTarget } from "../panel/pantherSurface";
import { useActiveThreadRef } from "../panel/useActiveThreadRef";
import {
  activatePantherWebview,
  dismissSlackHuddle,
  isCurrentSlackHuddle,
  pantherWebviewTabId,
  type SlackHuddle,
  usePantherWebviewStore,
} from "../webview/pantherWebviewStore";
import { readSlackDirectory, useSlackState, verifySlackIdentity } from "./slackStore";

const TITLE = "You’re invited to a Slack huddle";
const INVITE_LIFETIME_MS = 60_000;

function slackVisible() {
  return useBrowserSurfaceStore.getState().byTabId[pantherWebviewTabId("slack")]?.visible === true;
}

function focused() {
  return document.visibilityState === "visible" && document.hasFocus();
}

function watchSlackHuddle(invite: SlackHuddle, loginId: string, openSlack: () => void) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, invite.account]);
  const expires = invite.startedAt + INVITE_LIFETIME_MS;
  const current = () => !signal.aborted && Date.now() < expires && isCurrentSlackHuddle(invite);
  const dismiss = () => dismissSlackHuddle(invite);
  let toastId: ReturnType<typeof toastManager.add> | undefined;
  let notification: Notification | undefined;

  const sameLogin = async () => {
    const status = await window.desktopBridge?.getWebAppSignInStatus?.().catch(() => null);
    return status?.slack && status.loginIds?.slack === loginId;
  };
  const open = async () => {
    if (!current()) return;
    if (!(await sameLogin())) return dismiss();
    if (!current()) return;
    dismiss();
    window.focus();
    void window.desktopBridge?.revealWindow().catch(() => undefined);
    if (!slackVisible()) openSlack();
  };
  const showInApp = () => {
    if (!current()) return;
    notification?.close();
    notification = undefined;
    if (slackVisible()) return dismiss();
    toastId ??= toastManager.add({
      title: TITLE,
      type: "info",
      timeout: 0,
      data: {
        hideCopyButton: true,
        leadingIcon: <HeadphonesIcon aria-hidden className="size-4 text-info-foreground" />,
      },
      actionProps: { children: "Open Slack", onClick: () => void open() },
      onClose: dismiss,
    });
  };

  const show = () => {
    if (!current()) return;
    if (focused() || typeof Notification === "undefined" || Notification.permission !== "granted") {
      return showInApp();
    }
    try {
      notification = new Notification(TITLE, {
        body: "Open Slack to respond.",
        tag: "panther:slack-huddle",
      });
      notification.addEventListener("click", () => void open(), { signal });
      const onReturn = () => {
        if (notification && focused()) showInApp();
      };
      window.addEventListener("focus", onReturn, { signal });
      document.addEventListener("visibilitychange", onReturn, { signal });
    } catch {
      // The OS may still block delivery. Keep the in-app action available.
      showInApp();
    }
  };

  if (!current() || (slackVisible() && focused())) return dismiss();
  const timer = window.setTimeout(dismiss, Math.max(0, expires - Date.now()));
  invite.account.addEventListener("abort", dismiss, { signal: controller.signal });
  const unsubscribe = useBrowserSurfaceStore.subscribe(() => {
    if (slackVisible() && focused()) dismiss();
  });
  // Avoid loading a workspace's message directory on startup just to verify the team.
  const directory = readSlackDirectory();
  void Promise.all([directory?.verified ? directory.identity : verifySlackIdentity(), sameLogin()])
    .then(([identity, matches]) => {
      if (signal.aborted) return;
      if (!matches || identity.team_id !== invite.teamId) return dismiss();
      show();
    })
    .catch(() => {
      if (!signal.aborted) dismiss();
    });
  return () => {
    controller.abort();
    unsubscribe();
    window.clearTimeout(timer);
    if (toastId !== undefined) toastManager.close(toastId);
    notification?.close();
    dismiss();
  };
}

export function SlackHuddleNotifications() {
  const connections = useConnections();
  const { status, checkFailed } = useDesktopLogins();
  const loginId = status?.slack ? status.loginIds?.slack : null;
  const ready = connections.status === "ready" && connectionReady(connections.data.slack);
  const checking = connections.status === "loading" || (!status && !checkFailed);
  const invite = usePantherWebviewStore((state) => state.slackHuddle);
  const guestTeam = usePantherWebviewStore(
    (state) => state.slackContext.teamId ?? state.unreadSlackTeam,
  );
  const knownTeam = useSlackState((state) => state.verifiedTeam);
  const navigate = useNavigate();
  const thread = useActiveThreadRef();
  const openSlack = useStableCallback(() => {
    // Reveal the parked guest without replaying a previous message deep link over the invite.
    if (thread)
      useRightPanelStore.getState().openPanther(thread, defaultPantherSurfaceTarget("slack"));
    else void navigate({ to: "/slack", search: {} });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the signed-in desktop guest listening even before the first Slack visit
  useEffect(() => {
    if (ready && loginId) activatePantherWebview("slack");
  }, [ready, loginId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- verify a parked guest without loading channels or messages before the first Slack visit
  useEffect(() => {
    if (!ready || !loginId || !guestTeam || knownTeam) return;
    const check = () => void verifySlackIdentity().catch(() => undefined);
    check();
    window.addEventListener("online", check);
    window.addEventListener("focus", check);
    return () => {
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
    };
  }, [ready, loginId, guestTeam, knownTeam]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tie system notifications and toasts to the lifetime of Slack's actual invite
  useEffect(() => {
    if (!invite || checking) return;
    if (!ready || !loginId) return dismissSlackHuddle(invite);
    return watchSlackHuddle(invite, loginId, openSlack);
  }, [invite, checking, ready, loginId, openSlack]);

  return null;
}
