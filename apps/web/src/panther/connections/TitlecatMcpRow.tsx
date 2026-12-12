import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { CircleAlertIcon, CircleCheckIcon, PlugIcon } from "lucide-react";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";

import { useMcpSignInDialog } from "../../components/chat/McpSignInDialog";
import { SettingsRow } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { m } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { DisconnectAgentTools } from "./DisconnectAgentTools";
import { useTitlecatGateway } from "./PantherAgentSetup";
import { agentToolsMessage, titlecatGatewayStatus, workspaceAgentGrant } from "./titlecatMcp";

interface RowProps {
  readonly mode: "setup" | "settings";
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export function TitlecatMcpRow(props: RowProps) {
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  return <SessionRow key={`${props.environmentId}:${epoch}`} {...props} />;
}

function Warn({ children }: { readonly children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <CircleAlertIcon className="size-3.5 shrink-0 text-warning" />
      {children}
    </span>
  );
}

async function dialogStep<A>(action: () => Promise<A>) {
  try {
    return { ok: true, value: await action() } as const;
  } catch (error) {
    return { ok: false, message: agentToolsMessage(error) } as const;
  }
}

function SessionRow({ mode, environmentId, label }: RowProps) {
  const navigate = useNavigate();
  const { workspace, plan, canEnable, query, signIn, progress, activate } =
    useTitlecatGateway(environmentId);
  const { begin, dialog } = useMcpSignInDialog({
    server: "titlecat",
    start: () => dialogStep(() => signIn.begin(plan!)),
    complete: (callbackUrl) => dialogStep(() => signIn.complete(callbackUrl)),
  });
  const ready = plan?.kind === "ready";
  const { data, dataUpdatedAt, error, isPending, refresh } = useEnvironmentQuery(
    ready ? query : null,
    m,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sign-out in Tools or another client can invalidate a cached gateway result
  useEffect(() => {
    if (!ready) return;
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [ready, refresh]);

  const server = data && !error && !isPending ? titlecatGatewayStatus(data) : null;
  const checkGrant = workspace && server === "signed-in" && !progress?.busy;
  const grant = useTitlecatQuery(
    `agent-tools:${environmentId}:${checkGrant}:${dataUpdatedAt}`,
    (signal) => (checkGrant ? workspaceAgentGrant(signal) : Promise.resolve(false)),
  );
  const description = workspace
    ? `Let agents on ${label} ask Kit and work with company records using your TitleCat account.`
    : mode === "setup" && !ready
      ? `Optional. Sign in separately to let agents on ${label} ask Kit and work with company records.`
      : `Agents on ${label} use a separate TitleCat sign-in to ask Kit and work with company records.`;

  const manage = (
    <Button
      size="sm"
      variant="outline"
      onClick={() => void navigate({ to: "/settings/tools", search: { machine: environmentId } })}
    >
      Manage in Tools
    </Button>
  );
  const recheck = (
    <Button size="sm" variant="outline" disabled={isPending} onClick={refresh}>
      Check again
    </Button>
  );

  let status: ReactNode = null;
  let control: ReactNode = mode === "settings" ? manage : null;
  if (progress?.busy) {
    status = <span role="status">Connecting TitleCat tools…</span>;
    control = <Spinner />;
  } else if (!plan) {
    status = "Waiting for this machine to connect…";
  } else if (plan.kind === "custom") {
    status = <Warn>This computer has a custom TitleCat configuration.</Warn>;
    control = manage;
  } else if (plan.kind === "locked") {
    status = <Warn>Your organization has turned off the gateway or TitleCat tools.</Warn>;
  } else if (plan.kind === "enable" || server === "signed-out") {
    if (!canEnable) {
      status = <Warn>This connection can’t manage agent tools.</Warn>;
    } else {
      status = progress?.error ? (
        <Warn>{progress.error}</Warn>
      ) : ready ? (
        <Warn>Agents are signed out of TitleCat.</Warn>
      ) : plan.patch.mcpGatewayEnabled ? (
        "Turns on the MCP gateway for all HTTP tools. Other tools may ask you to sign in again."
      ) : (
        "TitleCat tools are turned off."
      );
      control = (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button size="sm" onClick={workspace ? activate : () => void begin()}>
            {progress?.error ? "Try again" : ready ? "Sign in for agents" : "Enable tools"}
          </Button>
          {(mode === "settings" && ready) ||
          (plan.kind === "enable" && plan.existing && progress?.error)
            ? manage
            : null}
        </div>
      );
    }
  } else if (isPending || (!data && !error) || (checkGrant && grant.status === "loading")) {
    status = <span role="status">Checking agent access…</span>;
    control = <Spinner />;
  } else if (server === "signed-in" && (!workspace || (grant.status === "ready" && grant.data))) {
    status = (
      <span className="inline-flex items-center gap-1.5">
        <CircleCheckIcon className="size-3.5 shrink-0 text-success" />
        {workspace ? "Connected to your TitleCat account." : "Agents signed in separately."} Open
        threads may need an agent restart.
      </span>
    );
    if (workspace && mode === "settings") {
      control = (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {manage}
          <DisconnectAgentTools environmentId={environmentId} onDisconnected={refresh} />
        </div>
      );
    }
  } else if (server === "signed-in" && grant.status === "ready") {
    status = (
      <Warn>This agent sign-in isn’t linked to your account. Sign out in Tools to connect it.</Warn>
    );
    control = manage;
  } else {
    status = (
      <Warn>
        {progress?.error ??
          (server === "signed-in"
            ? "Couldn't verify agent access for this TitleCat account."
            : "Couldn't verify TitleCat sign-in on this computer.")}
      </Warn>
    );
    control = (
      <div className="flex flex-wrap items-center justify-end gap-2">
        {recheck}
        {mode === "settings" ? manage : null}
      </div>
    );
  }

  return (
    <>
      <SettingsRow
        title={
          <span className="inline-flex items-center gap-2">
            <PlugIcon className="size-4 text-muted-foreground" />
            TitleCat tools for agents
          </span>
        }
        description={description}
        status={status}
        control={control}
      />
      {dialog}
    </>
  );
}
