import { useLocation } from "@tanstack/react-router";
import { CatIcon, CircleAlertIcon, CircleCheckIcon, HashIcon, MailIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { TitlecatProjectRow } from "../project/TitlecatProjectRow";
import { TitlecatMcpRow } from "./TitlecatMcpRow";
import { WebAppSignInRows } from "./WebAppSignInRows";
import { signOutOfTitlecat, startTitlecatSignIn } from "../titlecat/titlecatAdmin";
import type { ConnectionProvider, ConnectionStatus } from "../titlecat/workspaceApi";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import {
  PROVIDER_NAMES,
  connectAccount,
  disconnectAccount,
  reloadConnections,
  useConnections,
} from "./connections";

/** `setup` is first-run onboarding (connect only); `settings` adds reconnect, disconnect and sign out. */
type Mode = "setup" | "settings";

const PROVIDER_ICONS: Readonly<Record<ConnectionProvider, ReactNode>> = {
  google: <MailIcon className="size-4 text-muted-foreground" />,
  slack: <HashIcon className="size-4 text-muted-foreground" />,
};

const PROVIDER_USES: Readonly<Record<ConnectionProvider, string>> = {
  google: "Mail, Calendar, contacts and meeting prep, using your own Google Workspace account.",
  slack: "Read and send Slack messages as you, with your own unreads and sections.",
};

function RowTitle({ icon, children }: { readonly icon: ReactNode; readonly children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      {icon}
      {children}
    </span>
  );
}

function Status({
  tone,
  children,
}: {
  readonly tone: "ok" | "warn" | "muted";
  readonly children: ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {tone === "ok" ? (
        <CircleCheckIcon className="size-3.5 text-success" />
      ) : tone === "warn" ? (
        <CircleAlertIcon className="size-3.5 text-warning" />
      ) : null}
      {children}
    </span>
  );
}

/** One click per action while it runs, so a slow TitleCat answer can't start two consent flows. */
function useBusy() {
  const [busy, setBusy] = useState(false);
  const run = (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    void action().finally(() => setBusy(false));
  };
  return [busy, run] as const;
}

function TitlecatRow({
  mode,
  employee,
}: {
  readonly mode: Mode;
  readonly employee: string | null;
}) {
  const signedIn = useTitlecatSignedIn();
  const returnTo = useLocation({ select: (location) => location.href });
  const [phase, setPhase] = useState<"idle" | "starting" | "external" | "failed">("idle");
  const signIn = () => {
    setPhase("starting");
    startTitlecatSignIn(returnTo).then(
      (result) => setPhase(result === "external" ? "external" : "starting"),
      () => setPhase("failed"),
    );
  };
  return (
    <SettingsRow
      title={
        <RowTitle icon={<CatIcon className="size-4 text-muted-foreground" />}>TitleCat</RowTitle>
      }
      description="Your company account. Home, CRM and briefs come from TitleCat, and it holds your Google and Slack connections."
      status={
        signedIn ? (
          <Status tone="ok">{employee === null ? "Signed in" : `Signed in as ${employee}`}</Status>
        ) : phase === "external" ? (
          <Status tone="muted">Finish signing in in your browser.</Status>
        ) : phase === "failed" ? (
          <Status tone="warn">Couldn't reach TitleCat. Check your connection and try again.</Status>
        ) : (
          <Status tone="muted">Not signed in</Status>
        )
      }
      control={
        signedIn ? (
          mode === "settings" ? (
            <Button size="sm" variant="outline" onClick={signOutOfTitlecat}>
              Sign out
            </Button>
          ) : null
        ) : (
          <Button size="sm" disabled={phase === "starting"} onClick={signIn}>
            {phase === "starting" ? <Spinner /> : null}
            {phase === "external" ? "Open sign-in again" : "Sign in with TitleCat"}
          </Button>
        )
      }
    />
  );
}

function ProviderRow({
  mode,
  provider,
  status,
}: {
  readonly mode: Mode;
  readonly provider: ConnectionProvider;
  /** `null` while signed out, `undefined` while loading, or a failure message. */
  readonly status: ConnectionStatus | string | null | undefined;
}) {
  const name = PROVIDER_NAMES[provider];
  const [busy, run] = useBusy();
  const connect = () => run(() => connectAccount(provider));
  const retry = (
    <Button size="sm" variant="outline" onClick={reloadConnections}>
      Check again
    </Button>
  );

  let line: ReactNode;
  let control: ReactNode = null;
  if (status === null) {
    line = <Status tone="muted">Sign in to TitleCat first.</Status>;
  } else if (status === undefined) {
    line = (
      <span className="inline-flex items-center gap-1.5">
        <Spinner className="size-3" />
        Checking…
      </span>
    );
  } else if (typeof status === "string") {
    line = (
      <Status tone="warn">
        Couldn't check {name}: {status}
      </Status>
    );
    control = retry;
  } else if (status.unavailable === true) {
    line = (
      <Status tone="warn">{name} isn't answering right now, so Panther can't check it.</Status>
    );
    control = retry;
  } else if (!status.connected) {
    line = <Status tone="muted">Not connected</Status>;
    control = (
      <Button size="sm" disabled={busy} onClick={connect}>
        {busy ? <Spinner /> : null}
        Connect {name}
      </Button>
    );
  } else {
    const account = status.email ? ` as ${status.email}` : "";
    const missing = status.missingScopes ?? [];
    line =
      missing.length > 0 ? (
        <Status tone="warn">Connected{account}, but Panther needs new permissions.</Status>
      ) : (
        <Status tone="ok">Connected{account}</Status>
      );
    const action = missing.length > 0 ? "Grant access" : mode === "settings" ? "Reconnect" : null;
    control = (
      <>
        {action === null ? null : (
          <Button
            size="sm"
            variant={missing.length > 0 ? "default" : "outline"}
            disabled={busy}
            onClick={connect}
          >
            {busy ? <Spinner /> : null}
            {action}
          </Button>
        )}
        {mode === "settings" ? (
          <Button
            size="sm"
            variant="ghost-destructive"
            onClick={() => void disconnectAccount(provider)}
          >
            Disconnect
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <SettingsRow
      title={<RowTitle icon={PROVIDER_ICONS[provider]}>{name}</RowTitle>}
      description={PROVIDER_USES[provider]}
      status={line}
      control={control}
    />
  );
}

/** TitleCat, Google and Slack with their state and the one action each needs. */
export function AccountRows({ mode }: { readonly mode: Mode }) {
  const connections = useConnections();
  const statusOf = (provider: ConnectionProvider) =>
    connections.status === "signed-out"
      ? null
      : connections.status === "loading"
        ? undefined
        : connections.status === "error"
          ? connections.message
          : connections.data[provider];
  return (
    <SettingsSection
      title="Accounts"
      hideTitle={mode === "setup"}
      description={
        mode === "settings"
          ? "Panther works as you through these. Reconnect one if it stops working or asks for new permissions."
          : undefined
      }
    >
      <TitlecatRow
        mode={mode}
        employee={connections.status === "ready" ? connections.data.employee : null}
      />
      <ProviderRow mode={mode} provider="google" status={statusOf("google")} />
      <ProviderRow mode={mode} provider="slack" status={statusOf("slack")} />
      <WebAppSignInRows mode={mode} />
      <TitlecatProjectRow mode={mode} />
      <TitlecatMcpRow mode={mode} />
    </SettingsSection>
  );
}
