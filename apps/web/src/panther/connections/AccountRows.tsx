import { Link, useLocation } from "@tanstack/react-router";
import {
  CatIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  HashIcon,
  MailIcon,
  MicIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { GranolaAccountRow } from "../granola/GranolaAccountRow";
import { SLACK_WEB_HOME_URL } from "../slack/slackRoute";
import { startTitlecatSignIn } from "../titlecat/titlecatAdmin";
import type { ConnectionProvider, ConnectionStatus } from "../titlecat/workspaceApi";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { useAgentAccessChoice } from "./AgentAccessChoice";
import { useTitlecatSignOut } from "./DisconnectAgentTools";
import { AgentSettings } from "./AgentSettings";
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
  google: "Read and send mail, look up contacts and prepare for meetings.",
  slack: "Find conversations and send messages as you.",
};

function RowTitle({
  icon: Icon,
  children,
}: {
  readonly icon: LucideIcon;
  readonly children: ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-2">
      <Icon className="size-4 text-muted-foreground" />
      {children}
    </span>
  );
}

function Status({
  tone,
  children,
}: {
  readonly tone: "ok" | "warn";
  readonly children: ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 wrap-anywhere" role="status">
      {tone === "ok" ? (
        <CircleCheckIcon className="size-3.5 shrink-0 text-success" />
      ) : (
        <CircleAlertIcon className="size-3.5 shrink-0 text-warning" />
      )}
      {children}
    </span>
  );
}

function TitlecatRow({
  mode,
  signedIn,
  employee,
}: {
  readonly mode: Mode;
  readonly signedIn: boolean;
  readonly employee: string | null;
}) {
  const returnTo = useLocation({ select: (location) => location.href });
  const [phase, setPhase] = useState<"idle" | "starting" | "external" | "failed">("idle");
  const signOut = useTitlecatSignOut();
  const { includeTools, choice } = useAgentAccessChoice();
  const signIn = () => {
    setPhase("starting");
    startTitlecatSignIn(returnTo, includeTools).then(
      (result) => setPhase(result === "external" ? "external" : "starting"),
      () => setPhase("failed"),
    );
  };
  return (
    <SettingsRow
      title={<RowTitle icon={CatIcon}>TitleCat</RowTitle>}
      description={
        !signedIn && choice
          ? choice
          : mode === "setup"
            ? undefined
            : signedIn
              ? "Signing out also disconnects agents linked to this login. Separate sign-ins stay connected."
              : "Sign in for Home, CRM and shared mail. Then choose which work accounts to connect."
      }
      status={
        signedIn ? (
          <Status tone="ok">{employee === null ? "Signed in" : `Signed in as ${employee}`}</Status>
        ) : phase === "external" ? (
          <span role="status">Complete sign-in in your browser, then return here.</span>
        ) : phase === "failed" ? (
          <Status tone="warn">Couldn't reach TitleCat. Check your connection and try again.</Status>
        ) : null
      }
      control={
        signedIn ? (
          mode === "settings" ? (
            <Button size="sm" variant="outline" onClick={signOut}>
              Sign out
            </Button>
          ) : null
        ) : (
          <Button size="sm" disabled={phase === "starting"} onClick={signIn}>
            {phase === "starting" ? <Spinner /> : null}
            {phase === "external" ? "Reopen sign-in" : "Sign in with TitleCat"}
          </Button>
        )
      }
    />
  );
}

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
    <SettingsRow
      title={<RowTitle icon={provider === "google" ? MailIcon : HashIcon}>{name}</RowTitle>}
      description={PROVIDER_USES[provider]}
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
          <div className="flex flex-wrap gap-2">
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
          </div>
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
    message = <Status tone="warn">Couldn't check the Slack login on this device.</Status>;
  } else if (local === undefined) {
    message = <span role="status">Checking Slack on this device…</span>;
  } else if (ready) {
    message = <Status tone="ok">{connected} · Signed in on this device</Status>;
  } else if (approved) {
    message = (
      <Status tone="warn">
        {connected}. Sign in on this device to open Slack and join huddles.
      </Status>
    );
  } else if (local || status.connected) {
    message = (
      <Status tone="warn">
        {local ? "Signed in on this device. " : ""}
        {status.connected
          ? "Panther needs additional Slack permissions."
          : "Approve access for Panther to read and send messages."}
      </Status>
    );
  }

  return (
    <SettingsRow
      title={<RowTitle icon={HashIcon}>Slack</RowTitle>}
      description="Open Slack, join huddles and let Panther find and send messages as you."
      status={message}
      control={
        ready && mode === "setup" ? null : (
          <div className="flex max-w-xs flex-wrap justify-end gap-2">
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
            {mode === "settings" && local && loginId && window.desktopBridge?.signOutWebApp ? (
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
          </div>
        )
      }
    />
  );
}

export function AccountRows({ mode }: { readonly mode: Mode }) {
  const connections = useConnections();
  const logins = useDesktopLogins();
  const signedIn = useTitlecatSignedIn();
  return (
    <>
      <SettingsSection
        id="workspace-accounts"
        title="Workspace accounts"
        hideTitle={mode === "setup"}
        headerAction={
          <Button size="sm" variant="ghost-muted" render={<Link to="/setup" hash="accounts" />}>
            Reopen setup
          </Button>
        }
      >
        <TitlecatRow
          key={signedIn ? "in" : "out"}
          mode={mode}
          signedIn={signedIn}
          employee={connections.status === "ready" ? connections.data.employee : null}
        />
        {signedIn ? (
          connections.status === "ready" ? (
            <>
              <ProviderRow mode={mode} provider="google" status={connections.data.google} />
              {logins.supported ? (
                <DesktopSlackRow mode={mode} status={connections.data.slack} logins={logins} />
              ) : (
                <ProviderRow mode={mode} provider="slack" status={connections.data.slack} />
              )}
            </>
          ) : connections.status === "loading" ? (
            <SettingsRow title="Checking Google and Slack…" control={<Spinner />} />
          ) : (
            <SettingsRow
              title="Google and Slack"
              status={
                <Status tone="warn">
                  {connections.status === "error"
                    ? connections.message
                    : "Couldn't check your accounts."}
                </Status>
              }
              control={<RetryButton />}
            />
          )
        ) : null}
        <GranolaAccountRow mode={mode} />
        <SettingsRow
          title={<RowTitle icon={MicIcon}>Dictation (optional)</RowTitle>}
          description="Choose Apple Speech on supported Macs, or select your own computer and download Parakeet. Neither needs an API key."
          control={
            <Button
              size="sm"
              variant="outline"
              render={<Link to="/settings/voice" hash="voice-transcription-destination" />}
            >
              Voice settings
            </Button>
          }
        />
      </SettingsSection>
      <AgentSettings mode={mode} signedIn={signedIn} />
      {mode === "settings" || signedIn ? (
        <WebAppSignInRows
          mode={mode}
          logins={logins}
          showSlack={!signedIn || connections.status === "error"}
        />
      ) : null}
    </>
  );
}
