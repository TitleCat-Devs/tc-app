import { Link } from "@tanstack/react-router";
import { HashIcon, MailIcon, PlugIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { GranolaAccountRow } from "../granola/GranolaAccountRow";
import { TitlecatProjectRow } from "../project/TitlecatProjectRow";
import { SLACK_WEB_HOME_URL } from "../slack/slackRoute";
import type { ConnectionProvider, ConnectionStatus } from "../titlecat/workspaceApi";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { AgentSettings } from "./AgentSettings";
import { ConnectionGroup, ConnectionRow, ConnectionStatus as Status } from "./ConnectionLayout";
import { DictationRow } from "./DictationRow";
import { OnePasswordRow } from "./OnePasswordRow";
import { TitlecatAccount } from "./TitlecatAccount";
import { WebAppSignInRows, signOutWebApp } from "./WebAppSignInRows";
import { SlackSignIn, useDesktopLogins, type DesktopLogins } from "./slackSignIn";
import {
  PROVIDER_NAMES,
  connectAccount,
  connectionReady,
  disconnectAccount,
  reloadConnections,
  useConnections,
} from "./connections";

type Mode = "setup" | "settings";

const PROVIDER_USES: Readonly<Record<ConnectionProvider, string>> = {
  google: "Read and send your own mail, find contacts and see your calendar.",
  slack: "Search conversations and send messages as you.",
};

function RetryButton() {
  return (
    <Button size="sm" variant="outline" onClick={reloadConnections}>
      Check again
    </Button>
  );
}

function ProviderRow({
  mode,
  provider,
  status,
}: {
  readonly mode: Mode;
  readonly provider: ConnectionProvider;
  readonly status: ConnectionStatus;
}) {
  const name = PROVIDER_NAMES[provider];
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [opened, setOpened] = useState(false);
  const run = (action: "connect" | "disconnect") => {
    if (busy) return;
    setBusy(action);
    setOpened(false);
    const operation =
      action === "connect" ? connectAccount(provider).then(setOpened) : disconnectAccount(provider);
    void operation.finally(() => setBusy(null));
  };
  const needsAccess = status.connected && (status.missingScopes?.length ?? 0) > 0;
  const waiting = opened && (!status.connected || needsAccess);
  const account = status.email ? ` as ${status.email}` : "";
  const action = !status.connected
    ? "Connect"
    : needsAccess
      ? "Grant access"
      : mode === "settings"
        ? "Reconnect"
        : null;
  return (
    <ConnectionRow
      icon={provider === "google" ? MailIcon : HashIcon}
      title={name}
      description={
        !status.connected && !waiting && !status.unavailable ? PROVIDER_USES[provider] : null
      }
      status={
        status.unavailable ? (
          <Status tone="warn">Couldn't check {name} right now.</Status>
        ) : waiting ? (
          <span role="status">Finish connecting {name} in your browser.</span>
        ) : needsAccess ? (
          <Status tone="warn">Connected{account}. Panther needs additional permissions.</Status>
        ) : status.connected ? (
          <Status tone="ok">Connected{account}</Status>
        ) : null
      }
      control={
        status.unavailable ? (
          <RetryButton />
        ) : action === null ? null : (
          <>
            {waiting ? <RetryButton /> : null}
            <Button
              size="sm"
              variant={waiting ? "ghost-muted" : "outline"}
              disabled={busy !== null}
              onClick={() => run("connect")}
              aria-label={
                waiting
                  ? `Reopen ${name} sign-in`
                  : status.connected
                    ? `${action} for ${name}`
                    : `Connect ${name}`
              }
            >
              {busy === "connect" ? <Spinner /> : null}
              {waiting ? "Reopen" : action}
            </Button>
            {mode === "settings" && status.connected ? (
              <Button
                size="sm"
                variant="ghost-destructive"
                disabled={busy !== null}
                aria-label={`Disconnect ${name}`}
                onClick={() => run("disconnect")}
              >
                {busy === "disconnect" ? <Spinner /> : null}
                Disconnect
              </Button>
            ) : null}
          </>
        )
      }
    />
  );
}

function DesktopSlackRow({
  mode,
  status,
  logins,
}: {
  readonly mode: Mode;
  readonly status: ConnectionStatus;
  readonly logins: DesktopLogins;
}) {
  const { busy, setBusy, setStatus, checkFailed } = logins;
  const local = logins.status?.slack;
  const loginId = logins.status?.loginIds?.slack;
  const approved = connectionReady(status);
  const ready = approved && local === true;
  const connected = status.email ? `Connected as ${status.email}` : "Connected";
  const disconnect = () => {
    setBusy({ app: "slack", kind: "disconnect" });
    void disconnectAccount("slack").finally(() => setBusy(null));
  };

  let message: ReactNode = null;
  if (status.unavailable) {
    message = <Status tone="warn">Couldn't check Slack access right now.</Status>;
  } else if (checkFailed) {
    message = (
      <Status tone="warn">
        {approved ? `${connected}. ` : ""}Couldn't check the Slack login on this device.
      </Status>
    );
  } else if (local === undefined) {
    message = <span role="status">Checking Slack on this device…</span>;
  } else if (ready) {
    message = <Status tone="ok">{connected} · Login found on this device</Status>;
  } else if (approved) {
    message = (
      <Status tone="warn">
        {connected}. Sign in on this device to open Slack and join huddles.
      </Status>
    );
  } else if (local || status.connected) {
    message = (
      <Status tone="warn">
        {local ? "Login found on this device. " : ""}
        {status.connected
          ? `Panther needs additional Slack permissions${status.email ? ` for ${status.email}` : ""}.`
          : "Approve access for Panther to read and send messages."}
      </Status>
    );
  }

  return (
    <ConnectionRow
      icon={HashIcon}
      title="Slack"
      description={message ? null : "Join huddles, search conversations and send messages as you."}
      status={message}
      control={
        ready && mode === "setup" ? null : (
          <>
            {status.unavailable || checkFailed ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  if (checkFailed) setStatus("loading");
                  reloadConnections();
                }}
              >
                Check again
              </Button>
            ) : local === undefined ? (
              <Spinner />
            ) : (
              <SlackSignIn
                key={approved ? "approved" : "pending"}
                logins={logins}
                action={ready ? "reconnect" : approved ? "sign-in" : "connect"}
              />
            )}
            {checkFailed && !approved && !status.unavailable ? (
              <Button
                size="sm"
                variant="ghost-muted"
                disabled={busy !== null}
                onClick={() => void connectAccount("slack")}
              >
                Use browser
              </Button>
            ) : null}
            {approved && (local === false || checkFailed) ? (
              <Button
                size="sm"
                variant="ghost-muted"
                render={<a href={SLACK_WEB_HOME_URL} target="_blank" rel="noreferrer" />}
              >
                Open in browser
              </Button>
            ) : null}
            {mode === "settings" && status.connected && !status.unavailable ? (
              <Button
                size="sm"
                variant="ghost-destructive"
                disabled={busy !== null}
                aria-label="Disconnect Slack"
                onClick={disconnect}
              >
                Disconnect
              </Button>
            ) : null}
            {mode === "settings" && loginId && window.desktopBridge?.signOutWebApp ? (
              <Button
                size="sm"
                variant="ghost-destructive"
                disabled={busy !== null}
                aria-label="Sign out of Slack app on this device"
                onClick={() => void signOutWebApp(logins, "slack", loginId)}
              >
                Sign out on device
              </Button>
            ) : null}
          </>
        )
      }
    />
  );
}

function ServiceRows({
  mode,
  connections,
  logins,
}: {
  readonly mode: Mode;
  readonly connections: ReturnType<typeof useConnections>;
  readonly logins: DesktopLogins;
}) {
  if (connections.status === "ready") {
    return (
      <>
        <ProviderRow mode={mode} provider="google" status={connections.data.google} />
        {logins.supported ? (
          <DesktopSlackRow mode={mode} status={connections.data.slack} logins={logins} />
        ) : (
          <ProviderRow mode={mode} provider="slack" status={connections.data.slack} />
        )}
      </>
    );
  }
  if (connections.status === "loading") {
    return (
      <ConnectionRow icon={PlugIcon} title="Checking Google and Slack…" control={<Spinner />} />
    );
  }
  return (
    <ConnectionRow
      icon={PlugIcon}
      title="Google and Slack"
      status={
        <Status tone="warn">
          {connections.status === "error" ? connections.message : "Couldn’t check your accounts."}
        </Status>
      }
      control={<RetryButton />}
    />
  );
}

export function AccountRows({ mode }: { readonly mode: Mode }) {
  const connections = useConnections();
  const logins = useDesktopLogins();
  const signedIn = useTitlecatSignedIn();
  const services = signedIn ? (
    <ServiceRows
      key={`services:${logins.epoch}`}
      mode={mode}
      connections={connections}
      logins={logins}
    />
  ) : null;
  const webApps = (
    <WebAppSignInRows
      key={`device:${logins.epoch}`}
      mode={mode}
      logins={logins}
      showSlack={mode === "settings" && (!signedIn || connections.status === "error")}
    />
  );
  if (mode === "setup") {
    return (
      <>
        <ConnectionGroup
          title="Work apps"
          action={<span className="text-xs text-muted-foreground">Connect the ones you use</span>}
        >
          {webApps}
          {services ?? (
            <>
              <ConnectionRow
                icon={MailIcon}
                title="Google"
                description="Sign in with TitleCat to connect mail, contacts and calendar."
              />
              <ConnectionRow
                icon={HashIcon}
                title="Slack"
                description={
                  logins.status?.slack
                    ? "Login found on this device. Sign in with TitleCat to check workspace access."
                    : "Sign in with TitleCat to connect messages and huddles."
                }
              />
            </>
          )}
          <OnePasswordRow mode={mode} signedIn={signedIn} key={logins.epoch} />
          <GranolaAccountRow mode={mode} />
        </ConnectionGroup>
        <ConnectionGroup title="Optional">
          <TitlecatProjectRow mode={mode} />
          <DictationRow />
        </ConnectionGroup>
      </>
    );
  }

  return (
    <>
      <ConnectionGroup
        id="workspace-accounts"
        title="Workspace accounts"
        action={
          <Button size="sm" variant="ghost-muted" render={<Link to="/setup" hash="accounts" />}>
            Reopen setup
          </Button>
        }
      >
        <TitlecatAccount />
        {services}
      </ConnectionGroup>
      <ConnectionGroup id="agent-sessions" title="Agent sessions">
        <AgentSettings signedIn={signedIn} />
        <TitlecatProjectRow mode={mode} />
      </ConnectionGroup>
      <ConnectionGroup id="desktop-apps" title="On this device">
        <OnePasswordRow mode={mode} signedIn={signedIn} key={logins.epoch} />
        <DictationRow />
        <GranolaAccountRow mode={mode} />
        {webApps}
      </ConnectionGroup>
    </>
  );
}
