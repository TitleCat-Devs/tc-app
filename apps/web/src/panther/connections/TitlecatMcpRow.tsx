import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { PlugIcon } from "lucide-react";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";

import { useMcpSignInDialog } from "../../components/chat/McpSignInDialog";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { m } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { GATEWAY_NOTICE } from "./AgentAccessChoice";
import { ConnectionRow, ConnectionStatus } from "./ConnectionLayout";
import { useDisconnectAgentTools } from "./DisconnectAgentTools";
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

async function dialogStep<A>(action: () => Promise<A>) {
  try {
    return { ok: true, value: await action() } as const;
  } catch (error) {
    return { ok: false, message: agentToolsMessage(error) } as const;
  }
}

export function useVerifiedGateway(environmentId: EnvironmentId, enabled = true) {
  const gateway = useTitlecatGateway(environmentId);
  const { workspace, plan, query, progress } = gateway;
  const ready = enabled && plan?.kind === "ready";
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

  const { disconnecting, disconnect } = useDisconnectAgentTools(environmentId, refresh);
  const server =
    data && !error && !isPending && !disconnecting ? titlecatGatewayStatus(data) : null;
  const checkGrant = workspace && server === "signed-in" && !progress?.busy;
  const grant = useTitlecatQuery(
    `agent-tools:${environmentId}:${checkGrant}:${dataUpdatedAt}`,
    (signal) => (checkGrant ? workspaceAgentGrant(signal) : Promise.resolve(false)),
  );
  const connected =
    server === "signed-in" &&
    !progress?.busy &&
    (!workspace || (grant.status === "ready" && grant.data));
  return {
    ...gateway,
    connected,
    disconnecting,
    disconnect,
    server,
    ready,
    grant,
    checkGrant,
    data,
    error,
    isPending,
    refresh,
  };
}

function SessionRow(props: RowProps) {
  const gateway = useVerifiedGateway(props.environmentId);
  return <GatewayRow {...props} gateway={gateway} />;
}

export function GatewayRow({
  mode,
  environmentId,
  label,
  gateway,
}: RowProps & {
  readonly gateway: ReturnType<typeof useVerifiedGateway>;
}) {
  const navigate = useNavigate();
  const {
    workspace,
    plan,
    canEnable,
    signIn,
    progress,
    activate,
    connected,
    disconnecting,
    disconnect,
    server,
    ready,
    grant,
    checkGrant,
    data,
    error,
    isPending,
    refresh,
  } = gateway;
  const { begin, dialog } = useMcpSignInDialog({
    server: "titlecat",
    start: () => dialogStep(() => signIn.begin(plan!)),
    complete: (callbackUrl) => dialogStep(() => signIn.complete(callbackUrl)),
  });
  const description =
    !canEnable || server === "signed-in" || progress?.busy
      ? `On ${label}`
      : workspace
        ? `Let agents on ${label} ask Kit and use company records as you.`
        : `Sign in separately to let agents on ${label} ask Kit and use company records.`;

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
  if (disconnecting) {
    status = <span role="status">Disconnecting TitleCat tools…</span>;
    control = <Spinner />;
  } else if (progress?.busy) {
    status = <span role="status">Connecting TitleCat tools…</span>;
    control = <Spinner />;
  } else if (!plan) {
    status = "Waiting for this machine to connect…";
  } else if (plan.kind === "custom") {
    status = (
      <ConnectionStatus tone="warn">
        This computer has a custom TitleCat configuration.
      </ConnectionStatus>
    );
    control = manage;
  } else if (plan.kind === "locked") {
    status = (
      <ConnectionStatus tone="warn">
        Your organization has turned off the gateway or TitleCat tools.
      </ConnectionStatus>
    );
  } else if (plan.kind === "enable" || server === "signed-out") {
    if (!canEnable) {
      status = (
        <ConnectionStatus tone="warn">This connection can’t manage agent tools.</ConnectionStatus>
      );
    } else {
      status = progress?.error ? (
        <ConnectionStatus tone="warn">{progress.error}</ConnectionStatus>
      ) : ready ? (
        <ConnectionStatus tone="warn">Agents are signed out of TitleCat.</ConnectionStatus>
      ) : plan.kind === "enable" && plan.patch.mcpGatewayEnabled ? (
        GATEWAY_NOTICE
      ) : null;
      control = (
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={workspace ? () => activate() : () => void begin()}
          >
            {progress?.error ? "Try again" : ready ? "Sign in for agents" : "Enable tools"}
          </Button>
          {(mode === "settings" && ready) ||
          (plan.kind === "enable" && plan.existing && progress?.error)
            ? manage
            : null}
        </>
      );
    }
  } else if (isPending || (!data && !error) || (checkGrant && grant.status === "loading")) {
    status = <span role="status">Checking agent access…</span>;
    control = <Spinner />;
  } else if (connected) {
    status = (
      <ConnectionStatus tone="ok">
        {workspace ? "Connected to your TitleCat account." : "Agents signed in separately."}
        {mode === "settings" ? " Open threads may need an agent restart." : null}
      </ConnectionStatus>
    );
    if (workspace) {
      control = (
        <>
          {mode === "settings" ? manage : null}
          <Button size="sm" variant="outline" onClick={() => void disconnect()}>
            Disconnect
          </Button>
        </>
      );
    }
  } else if (server === "signed-in" && grant.status === "ready") {
    status = (
      <ConnectionStatus tone="warn">
        This agent sign-in isn’t linked to your account. Sign out in Tools to connect it.
      </ConnectionStatus>
    );
    control = manage;
  } else {
    status = (
      <ConnectionStatus tone="warn">
        {progress?.error ??
          (server === "signed-in"
            ? "Couldn't verify agent access for this TitleCat account."
            : "Couldn't verify TitleCat sign-in on this computer.")}
      </ConnectionStatus>
    );
    control = (
      <>
        {recheck}
        {mode === "settings" ? manage : null}
      </>
    );
  }

  return (
    <>
      <ConnectionRow
        icon={PlugIcon}
        title="TitleCat tools for agents"
        description={description}
        status={status}
        control={control}
      />
      {dialog}
    </>
  );
}
