import type { DesktopWebApp, DesktopWebAppSignInStatus } from "@t3tools/contracts";
import { useEffect, useState, useSyncExternalStore } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { SLACK_WEB_HOME_URL } from "../slack/slackRoute";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { pantherWebviewLoadUrl, usePantherWebviewStore } from "../webview/pantherWebviewStore";
import { connectAccount, connectSlackInApp, reloadConnections } from "./connections";

type LoginAction = {
  readonly app: DesktopWebApp;
  readonly kind: "sign-in" | "sign-out" | "disconnect";
};

export function useDesktopLogins() {
  const [result, setResult] = useState<{
    epoch: number;
    team: string | null;
    status: DesktopWebAppSignInStatus | "failed";
  } | null>(null);
  const [busy, setBusy] = useState<LoginAction | null>(null);
  const supported =
    window.desktopBridge?.getWebAppSignInStatus !== undefined &&
    window.desktopBridge?.signInWebApp !== undefined;
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  const team = usePantherWebviewStore((state) => state.slackContext.teamId);
  const loginState = result?.epoch === epoch && result.team === team ? result.status : null;
  const loading = loginState === null;
  const setStatus = (status: DesktopWebAppSignInStatus | "loading") =>
    setResult(status === "loading" ? null : { epoch, team, status });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Electron logins can change in another window or in the persistent Slack guest.
  useEffect(() => {
    if (!supported || busy) return;
    let request = 0;
    const read = () => {
      request += 1;
      const current = request;
      void window.desktopBridge?.getWebAppSignInStatus?.().then(
        (next) => {
          if (current === request) setResult({ epoch, team, status: next });
        },
        () => {
          if (current === request) setResult({ epoch, team, status: "failed" });
        },
      );
    };
    if (loading) read();
    window.addEventListener("focus", read);
    return () => {
      request += 1;
      window.removeEventListener("focus", read);
    };
  }, [supported, loading, busy, epoch, team]);

  return {
    supported,
    status: typeof loginState === "string" ? null : loginState,
    checkFailed: loginState === "failed",
    busy,
    setBusy,
    setStatus,
  };
}

export type DesktopLogins = ReturnType<typeof useDesktopLogins>;

function openSignedInSlack() {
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
  const [browser, setBrowser] = useState(false);
  const embedded = window.desktopBridge?.connectSlack !== undefined;
  const localOnly = action === "sign-in";

  const start = async (external: boolean) => {
    if (busy) return;
    const epoch = titlecatSessionEpoch();
    setBusy({ app: "slack", kind: "sign-in" });
    setBrowser(false);
    if (external) {
      const opened = await connectAccount("slack");
      if (epoch === titlecatSessionEpoch()) setBrowser(opened);
    } else {
      const next = localOnly
        ? await window.desktopBridge?.signInWebApp?.("slack").catch(() => {
            if (epoch === titlecatSessionEpoch()) {
              toastManager.add({ type: "error", title: "Couldn't open Slack. Try again." });
            }
          })
        : await connectSlackInApp();
      if (epoch === titlecatSessionEpoch()) {
        if (localOnly) reloadConnections();
        setStatus(next ?? "loading");
        if (next?.slack && status?.slack === false) openSignedInSlack();
      }
    }
    setBusy(null);
  };

  const waiting = browser && action === "connect";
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
        onClick={() => void start(!localOnly && !embedded)}
      >
        {busy?.app === "slack" && busy.kind === "sign-in" ? <Spinner /> : null}
        {localOnly
          ? "Sign in to Slack"
          : action === "reconnect"
            ? "Reconnect Slack"
            : "Connect Slack"}
      </Button>
      {!localOnly && embedded ? (
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={busy !== null}
          aria-label="Approve Slack access in browser"
          onClick={() => void start(true)}
        >
          Use browser
        </Button>
      ) : null}
    </>
  );
}
