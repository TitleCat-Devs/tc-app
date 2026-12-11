import { useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  isManagedSettingPath,
  type McpServerConfig,
  mcpServerTransportSummary,
  type ServerSettings,
} from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { CircleAlertIcon, CircleCheckIcon, PlugIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { useMcpSignInDialog } from "../../components/chat/McpSignInDialog";
import { SettingsRow } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { m } from "../../i18n/messages";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

const TITLECAT_MCP_SERVER_NAME = "titlecat";
const TITLECAT_MCP_URL = `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin/mcp`;

const TITLECAT_MCP_CONFIG: McpServerConfig = {
  enabled: true,
  transport: {
    type: "http",
    url: TITLECAT_MCP_URL,
    headers: [],
  },
};

const EMPTY_SETTINGS_ATOM = Atom.make<ServerSettings | null>(null);
const FALSE_PERMISSION_ATOM = Atom.make(false);

const ROW_DESCRIPTION =
  "Gives Codex, Claude and every other agent live TitleCat tools (ask_kit, company_info, link_session_items).";

function Title() {
  return (
    <span className="inline-flex items-center gap-2">
      <PlugIcon className="size-4 text-muted-foreground" />
      TitleCat MCP tools
    </span>
  );
}

function Ok({ children }: { readonly children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <CircleCheckIcon className="size-3.5 shrink-0 text-success" />
      {children}
    </span>
  );
}

function Warn({ children }: { readonly children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <CircleAlertIcon className="size-3.5 shrink-0 text-warning" />
      {children}
    </span>
  );
}

/**
 * One-click configuration of the TitleCat HTTP MCP server in T3's environment settings so every
 * provider automatically gets live TitleCat tools.
 */
export function TitlecatMcpRow({ mode }: { readonly mode: "setup" | "settings" }) {
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const settings = useAtomValue(
    environmentId === null
      ? EMPTY_SETTINGS_ATOM
      : serverEnvironment.settingsValueAtom(environmentId),
  );
  const canManage = useAtomValue(
    environmentId === null
      ? FALSE_PERMISSION_ATOM
      : serverEnvironment.mcpGatewaySignInStart.permissionAtom(environmentId),
  );
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(environmentId);
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signInNext, setSignInNext] = useState(false);

  const locked =
    policy !== undefined &&
    (policy.lockedSettings.includes("mcpServers") ||
      isManagedSettingPath(policy, `mcpServers.${TITLECAT_MCP_SERVER_NAME}`));
  const canEdit =
    environmentId !== null && settings !== null && canManage && canWriteSettings && !locked;

  const config =
    settings !== null && Object.hasOwn(settings.mcpServers, TITLECAT_MCP_SERVER_NAME)
      ? settings.mcpServers[TITLECAT_MCP_SERVER_NAME]
      : undefined;
  const matchesUrl = config?.transport.type === "http" && config.transport.url === TITLECAT_MCP_URL;
  const configured = config !== undefined && config.enabled && matchesUrl;
  const gatewayEnabled = settings?.mcpGatewayEnabled === true;

  const openTools = () => void navigate({ to: "/settings/tools" });

  const configure = async () => {
    if (environmentId === null || busy || !canEdit) return;
    setBusy(true);
    setError(null);
    const result = await save({
      environmentId,
      input: {
        patch: {
          mcpServers: {
            [TITLECAT_MCP_SERVER_NAME]: TITLECAT_MCP_CONFIG,
          },
        },
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    if (gatewayEnabled) setSignInNext(true);
    toastManager.add({
      type: "success",
      title: "TitleCat MCP tools configured",
      description: gatewayEnabled
        ? "Sign in once to share TitleCat access across all agents."
        : "Every agent now receives the TitleCat MCP server.",
    });
  };

  if (environmentId !== null && configured && gatewayEnabled) {
    return (
      <TitlecatMcpGatewayRow
        mode={mode}
        environmentId={environmentId}
        canManage={canManage}
        signInNext={signInNext}
        onSignInNextHandled={() => setSignInNext(false)}
        onOpenTools={openTools}
      />
    );
  }

  let status: ReactNode;
  let control: ReactNode = null;

  if (error !== null) {
    status = <Warn>{error}</Warn>;
    control = (
      <Button size="sm" disabled={busy || !canEdit} onClick={() => void configure()}>
        {busy ? <Spinner /> : null}
        Try again
      </Button>
    );
  } else if (environmentId === null || settings === null) {
    status = <span>Waiting for this machine to connect…</span>;
  } else if (configured) {
    status = (
      <Ok>Configured for every agent. Agents sign in to TitleCat when they first use a tool.</Ok>
    );
    control =
      mode === "settings" ? (
        <Button size="sm" variant="outline" onClick={openTools}>
          Manage in Tools
        </Button>
      ) : null;
  } else if (config !== undefined && !matchesUrl) {
    status = (
      <Warn>Configured at a custom endpoint ({mcpServerTransportSummary(config.transport)}).</Warn>
    );
    control = (
      <Button size="sm" variant="outline" onClick={openTools}>
        Manage in Tools
      </Button>
    );
  } else if (config !== undefined && !config.enabled) {
    status = <Warn>Turned off in Settings → Tools.</Warn>;
    control = (
      <Button size="sm" disabled={busy || !canEdit} onClick={() => void configure()}>
        {busy ? <Spinner /> : null}
        Enable TitleCat tools
      </Button>
    );
  } else {
    status = locked ? (
      <span>Managed by {policy.organization}.</span>
    ) : (
      <span>Not configured. Agents can't use TitleCat tools yet.</span>
    );
    control = (
      <Button size="sm" disabled={busy || !canEdit} onClick={() => void configure()}>
        {busy ? <Spinner /> : null}
        Configure TitleCat tools
      </Button>
    );
  }

  return (
    <SettingsRow
      title={<Title />}
      description={ROW_DESCRIPTION}
      status={status}
      control={control}
    />
  );
}

/** Gateway-aware row shown once `titlecat` is configured and T3's MCP gateway is enabled. */
function TitlecatMcpGatewayRow({
  mode,
  environmentId,
  canManage,
  signInNext,
  onSignInNextHandled,
  onOpenTools,
}: {
  readonly mode: "setup" | "settings";
  readonly environmentId: EnvironmentId;
  readonly canManage: boolean;
  readonly signInNext: boolean;
  readonly onSignInNextHandled: () => void;
  readonly onOpenTools: () => void;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.mcpGatewayServers({ environmentId, input: {} }),
    m,
  );
  const start = useAtomCommand(serverEnvironment.mcpGatewaySignInStart, { reportFailure: false });
  const complete = useAtomCommand(serverEnvironment.mcpGatewaySignInComplete, {
    reportFailure: false,
  });
  const server = query.data?.servers.find((entry) => entry.name === TITLECAT_MCP_SERVER_NAME);
  const offersSignIn = server?.signIn === "signed-out" && server.unavailable === undefined;

  const { begin, dialog } = useMcpSignInDialog({
    server: TITLECAT_MCP_SERVER_NAME,
    start: async () => {
      const result = await start({
        environmentId,
        input: { server: TITLECAT_MCP_SERVER_NAME },
      });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value.authorizationUrl };
    },
    complete: async (callbackUrl) => {
      const result = await complete({
        environmentId,
        input: { server: TITLECAT_MCP_SERVER_NAME, callbackUrl },
      });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value };
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens OAuth sign-in once the gateway reports the newly configured server needs it
  useEffect(() => {
    if (!signInNext || query.isPending || server === undefined) return;
    onSignInNextHandled();
    if (offersSignIn && canManage) void begin();
  }, [signInNext, query.isPending, server, offersSignIn, canManage, begin, onSignInNextHandled]);

  const manageButton =
    mode === "settings" ? (
      <Button size="sm" variant="outline" onClick={onOpenTools}>
        Manage in Tools
      </Button>
    ) : null;

  let status: ReactNode;
  let control: ReactNode = manageButton;

  if (query.data === null) {
    if (query.error === null) {
      status = (
        <span className="inline-flex items-center gap-1.5">
          <Spinner className="size-3" />
          Checking sign-in…
        </span>
      );
    } else {
      status = <Warn>Configured, but couldn't check sign-in: {query.error}</Warn>;
      control = (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button size="sm" variant="outline" onClick={() => query.refresh()}>
            Check again
          </Button>
          {manageButton}
        </div>
      );
    }
  } else if (server?.signIn === "signed-in") {
    status = <Ok>Configured and signed in for every agent.</Ok>;
  } else if (offersSignIn) {
    status = <Warn>Configured. Sign in once so every agent can use TitleCat tools.</Warn>;
    control = (
      <div className="flex flex-wrap items-center justify-end gap-2">
        {canManage ? (
          <Button size="sm" onClick={() => void begin()}>
            Sign in
          </Button>
        ) : null}
        {manageButton}
      </div>
    );
  } else if (server?.signIn === "unreachable") {
    status = <Warn>Configured, but TitleCat didn't answer the sign-in check.</Warn>;
    control = (
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => query.refresh()}>
          Check again
        </Button>
        {manageButton}
      </div>
    );
  } else {
    status = <Ok>Configured for every agent.</Ok>;
  }

  return (
    <>
      <SettingsRow
        title={<Title />}
        description={ROW_DESCRIPTION}
        status={status}
        control={control}
      />
      {dialog}
    </>
  );
}
