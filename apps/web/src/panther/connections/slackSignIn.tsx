import type { DesktopWebApp, DesktopWebAppSignInStatus } from "@t3tools/contracts";
import { ExternalLinkIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { SLACK_WEB_HOME_URL } from "../slack/slackRoute";
import { clearSlackWorkspace } from "../slack/slackStore";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { pantherWebviewLoadUrl, usePantherWebviewStore } from "../webview/pantherWebviewStore";
import { connectAccount, connectSlackInApp, reloadConnections } from "./connections";

type LoginAction = {
  readonly app: DesktopWebApp;
  readonly kind: "sign-in" | "sign-out" | "disconnect";
};

// Accounts, Slack and huddle alerts all observe the same desktop session.
type LoginUpdate = DesktopWebAppSignInStatus | "failed" | "loading";
const loginListeners = new Set<(update: LoginUpdate) => void>();
let pendingCheck: Promise<DesktopWebAppSignInStatus> | undefined;
let slackLoginId: string | null | undefined;
onTitlecatSessionReset(() => {
  pendingCheck = undefined;
  slackLoginId = undefined;
});

function updateDesktopLogins(status: LoginUpdate) {
  pendingCheck = undefined;
  if (typeof status !== "string") {
    const previous = slackLoginId;
    slackLoginId = status.loginIds?.slack;
    if (previous !== undefined && slackLoginId !== previous) clearSlackWorkspace();
  }
  for (const listener of loginListeners) listener(status);
}

function checkDesktopLogins() {
  if (pendingCheck) return;
  const check = window.desktopBridge?.getWebAppSignInStatus?.();
  if (!check) return;
  pendingCheck = check;
  const finish = (status: LoginUpdate) => {
    if (check === pendingCheck) updateDesktopLogins(status);
  };
  void check.then(finish, () => finish("failed"));
}

export function useDesktopLogins() {
  const [result, setResult] = useState<{
    epoch: number;
    team: string | null;
    status: DesktopWebAppSignInStatus | "failed";
  } | null>(null);
  const [pending, setPending] = useState<{ epoch: number; action: LoginAction } | null>(null);
  const supported =
    window.desktopBridge?.getWebAppSignInStatus !== undefined &&
    window.desktopBridge?.signInWebApp !== undefined;
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  const busy = pending?.epoch === epoch ? pending.action : null;
  const setBusy = (action: LoginAction | null) => {
    if (epoch === titlecatSessionEpoch()) setPending(action && { epoch, action });
  };
  const team = usePantherWebviewStore((state) => state.slackContext.teamId);
  const loginState = result?.epoch === epoch && result.team === team ? result.status : null;
  const loading = loginState === null;
  const setStatus = (status: DesktopWebAppSignInStatus | "loading") => {
    if (epoch === titlecatSessionEpoch()) updateDesktopLogins(status);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Electron logins can change in another window or in the persistent Slack guest.
  useEffect(() => {
    if (!supported) return;
    const receive = (status: LoginUpdate) => {
      if (epoch === titlecatSessionEpoch()) {
        setResult(status === "loading" ? null : { epoch, team, status });
      }
    };
    const onFocus = () => checkDesktopLogins();
    loginListeners.add(receive);
    if (!busy) {
      if (loading) checkDesktopLogins();
      window.addEventListener("focus", onFocus);
    }
    return () => {
      loginListeners.delete(receive);
      if (!loginListeners.size) pendingCheck = undefined;
      window.removeEventListener("focus", onFocus);
    };
  }, [supported, loading, busy, epoch, team]);

  return {
    supported,
    epoch,
    status: typeof loginState === "string" ? null : loginState,
    checkFailed: loginState === "failed",
    busy,
    setBusy,
    setStatus,
  };
}

export type DesktopLogins = ReturnType<typeof useDesktopLogins>;

export function openSignedInSlack() {
  const { activated, slackContext } = usePantherWebviewStore.getState();
  if (activated.slack && !slackContext.teamId) {
    pantherWebviewLoadUrl("slack", activated.slack.initialUrl ?? SLACK_WEB_HOME_URL);
  }
}

export function SlackSignIn({
  logins,
  action,
}: {
  readonly logins: DesktopLogins;
  readonly action: "sign-in" | "connect" | "reconnect";
}) {
  const { busy, setBusy, status, setStatus } = logins;
  const [browserEpoch, setBrowserEpoch] = useState<number | null>(null);
  const embedded = window.desktopBridge?.connectSlack !== undefined;
  const localOnly = action === "sign-in";

  const start = async (target: "device" | "browser" | "embedded") => {
    if (busy) return;
    const epoch = titlecatSessionEpoch();
    setBusy({ app: "slack", kind: "sign-in" });
    setBrowserEpoch(null);
    if (target === "browser") {
      const opened = await connectAccount("slack");
      if (opened && epoch === titlecatSessionEpoch()) setBrowserEpoch(epoch);
    } else {
      const next =
        target === "device"
          ? await window.desktopBridge?.signInWebApp?.("slack").catch(() => {
              if (epoch === titlecatSessionEpoch()) {
                toastManager.add({ type: "error", title: "Couldn't open Slack. Try again." });
              }
            })
          : await connectSlackInApp();
      if (epoch === titlecatSessionEpoch()) {
        if (target === "device") reloadConnections();
        setStatus(next ?? "loading");
        if (next?.slack && status?.slack === false) openSignedInSlack();
      }
    }
    setBusy(null);
  };

  const waiting = browserEpoch === logins.epoch && action === "connect";
  return (
    <>
      {waiting ? (
        <Button size="sm" variant="outline" onClick={reloadConnections}>
          Check again
        </Button>
      ) : null}
      <Button
        size="sm"
        variant={waiting ? "ghost-muted" : "outline"}
        disabled={busy !== null}
        onClick={() => void start(localOnly ? "device" : "browser")}
        title={localOnly ? "Sign in on this device" : "Approve Slack access in your browser"}
      >
        {busy?.app === "slack" && busy.kind === "sign-in" ? <Spinner /> : null}
        {localOnly
          ? "Sign in to Slack"
          : action === "reconnect"
            ? "Reconnect Slack"
            : "Connect Slack"}
        {!localOnly ? <ExternalLinkIcon aria-hidden /> : null}
      </Button>
      {!localOnly && embedded ? (
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={busy !== null}
          aria-label="Approve Slack access in Panther"
          onClick={() => void start("embedded")}
        >
          Use Panther
        </Button>
      ) : null}
    </>
  );
}
