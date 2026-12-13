import type { ConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  isManagedSettingPath,
  type ManagedPolicySummary,
  type McpGatewayServers,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import {
  FORK_DEV_URL_SCHEME,
  FORK_URL_SCHEME,
  TITLECAT_ADMIN_HOSTNAME,
} from "@t3tools/shared/forkBrand";

import { readPrimaryEnvironmentTarget } from "../../environments/primary/target";
import { requestTitlecat, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";

const ADMIN = `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin`;
export const TITLECAT_MCP_URL = `${ADMIN}/mcp`;
type Settings = Pick<ServerSettings, "mcpGatewayEnabled" | "mcpServers">;

function isPantherDesktop() {
  return (
    Boolean(window.desktopBridge) &&
    window.location.host === "app" &&
    (window.location.protocol === `${FORK_URL_SCHEME}:` ||
      window.location.protocol === `${FORK_DEV_URL_SCHEME}:`)
  );
}

function localBootstrap() {
  try {
    const primary = readPrimaryEnvironmentTarget();
    return primary?.source === "desktop-managed" ? primary.target : null;
  } catch {
    return null;
  }
}

// Only an intent can be recorded before the primary arrives. Activation still verifies both routes.
export function hasLocalAgentBootstrap() {
  return isPantherDesktop() && localBootstrap() !== null;
}

// Reading the desktop bootstrap requires synchronous IPC. A changed route gets a new immutable target.
const localTargets = new WeakSet<ConnectionTarget>();
export function isLocalAgentHost(
  environment: { readonly entry: { readonly target: ConnectionTarget } } | null,
) {
  const target = environment?.entry.target;
  if (target?._tag !== "PrimaryConnectionTarget" || !isPantherDesktop()) return false;
  if (localTargets.has(target)) return true;
  const local = localBootstrap();
  if (!local || local.httpBaseUrl !== target.httpBaseUrl || local.wsBaseUrl !== target.wsBaseUrl)
    return false;
  localTargets.add(target);
  return true;
}

export function titlecatMcpPlan(
  settings: Settings,
  policy?: Pick<ManagedPolicySummary, "lockedSettings">,
) {
  const config = Object.hasOwn(settings.mcpServers, "titlecat")
    ? settings.mcpServers.titlecat
    : undefined;
  if (
    config &&
    (config.transport.type !== "http" ||
      config.transport.url !== TITLECAT_MCP_URL ||
      config.transport.headers.length !== 0 ||
      config.transport.oauth !== undefined)
  ) {
    return { kind: "custom" } as const;
  }
  if (
    (!settings.mcpGatewayEnabled && isManagedSettingPath(policy, "mcpGatewayEnabled")) ||
    (!config?.enabled && isManagedSettingPath(policy, "mcpServers.titlecat"))
  ) {
    return { kind: "locked" } as const;
  }
  if (settings.mcpGatewayEnabled && config?.enabled) return { kind: "ready" } as const;
  return {
    kind: "enable",
    existing: config !== undefined,
    patch: {
      ...(!settings.mcpGatewayEnabled && { mcpGatewayEnabled: true }),
      ...(!config?.enabled && {
        mcpServers: {
          titlecat: {
            enabled: true,
            transport: { type: "http" as const, url: TITLECAT_MCP_URL, headers: [] },
          },
        },
      }),
    },
  } as const;
}

export function titlecatGatewayStatus(gateway: McpGatewayServers) {
  const server = gateway.servers.find((entry) => entry.name === "titlecat");
  if (!gateway.enabled || server?.summary !== TITLECAT_MCP_URL || server.unavailable) {
    return "unavailable";
  }
  return server.signIn;
}

const AGENT_TOOLS_ERROR = Symbol("agent-tools");
function agentToolsError(message: string) {
  return new Error(message, { cause: AGENT_TOOLS_ERROR });
}

export function agentToolsMessage(error: unknown) {
  if (titlecatErrorStatus(error) === 403) {
    return "Sign in to Panther again to grant access to agents on this computer.";
  }
  return error instanceof Error && error.cause === AGENT_TOOLS_ERROR
    ? error.message
    : "Couldn't connect TitleCat tools. Check your connection and try again.";
}

// Accept only the OAuth request produced by T3's MCP client. Keep its original encoding for TitleCat.
function parameters(url: string, endpoint: string, count: number) {
  if (
    typeof url === "string" &&
    url.length <= 16_384 &&
    url.startsWith(`${endpoint}?`) &&
    !/[\s#]/.test(url)
  ) {
    const params = new URL(url).searchParams;
    if (params.size === count) return params;
  }
  throw agentToolsError("TitleCat returned an unexpected sign-in address.");
}

function validateAuthorization(authorizationUrl: string) {
  const params = parameters(authorizationUrl, `${ADMIN}/authorize`, 8);
  const redirect = params.get("redirect_uri") ?? "";
  const state = params.get("state") ?? "";
  if (
    params.get("resource") !== TITLECAT_MCP_URL ||
    params.get("response_type") !== "code" ||
    params.get("scope") !== "sessions:read" ||
    !params.get("client_id")?.trim() ||
    !/^[\w-]{22}$/.test(state) ||
    !/^http:\/\/127\.0\.0\.1:(?:[2-5]\d{4}|60000)\/callback$/.test(redirect) ||
    params.get("code_challenge_method") !== "S256" ||
    !/^[\w-]{43}$/.test(params.get("code_challenge") ?? "")
  ) {
    throw agentToolsError("The gateway returned an unexpected TitleCat sign-in request.");
  }
  return { redirect, state };
}

export async function workspaceAgentGrant(signal?: AbortSignal) {
  const epoch = titlecatSessionEpoch();
  const result = await requestTitlecat<{ connected: boolean }>(
    "/api/agent-tools",
    signal ? { signal } : {},
  );
  if (epoch !== titlecatSessionEpoch() || typeof result?.connected !== "boolean") {
    throw agentToolsError("Couldn't verify agent access for this TitleCat account.");
  }
  return result.connected;
}

export interface TitlecatGateway {
  readonly current: () => boolean;
  readonly save: (patch: ServerSettingsPatch) => Promise<Settings>;
  readonly servers: () => Promise<McpGatewayServers>;
  readonly start: () => Promise<string>;
  readonly complete: (callbackUrl: string) => Promise<unknown>;
}

export function titlecatSignIn(
  gateway: TitlecatGateway,
  workspace: boolean,
  epoch = titlecatSessionEpoch(),
) {
  const check = () => {
    if (epoch !== titlecatSessionEpoch() || !gateway.current()) {
      throw agentToolsError("The account or computer changed. Start sign-in again.");
    }
  };
  const step = async <A>(run: () => Promise<A>) => {
    check();
    const result = await run();
    check();
    return result;
  };
  const requireLinkedGrant = async () => {
    if (workspace && !(await step(workspaceAgentGrant))) {
      throw agentToolsError(
        "This agent sign-in isn’t linked to your account. Sign out in Tools to connect it.",
      );
    }
  };
  const complete = async (callbackUrl: string) => {
    await step(() => gateway.complete(callbackUrl));
    const status = titlecatGatewayStatus(await step(gateway.servers));
    if (status !== "signed-in") {
      throw agentToolsError("The MCP gateway couldn't confirm sign-in. Check again.");
    }
    if (workspace && !(await step(workspaceAgentGrant))) {
      throw agentToolsError("Couldn't verify agent access for this TitleCat account.");
    }
  };
  const begin = async (plan: ReturnType<typeof titlecatMcpPlan>) => {
    if (plan.kind === "custom" || plan.kind === "locked") {
      throw agentToolsError("Review this server in Settings → Tools.");
    }
    if (plan.kind === "enable") {
      // T3 can retain a sign-in while Labs or the server is off. Don't activate someone else's grant.
      if (workspace && plan.existing) {
        const previous = (await step(gateway.servers)).servers.find(
          (entry) => entry.name === "titlecat",
        );
        if (previous?.summary !== TITLECAT_MCP_URL) {
          throw agentToolsError("The TitleCat server changed. Check Settings → Tools.");
        }
        if (previous.signIn === "signed-in") await requireLinkedGrant();
      }
      const updated = await step(() => gateway.save(plan.patch));
      if (titlecatMcpPlan(updated).kind !== "ready") {
        throw agentToolsError("Couldn't enable the MCP gateway and TitleCat tools.");
      }
    }
    const status = titlecatGatewayStatus(await step(gateway.servers));
    if (status === "signed-in") {
      await requireLinkedGrant();
      return null;
    }
    if (status !== "signed-out") {
      throw agentToolsError("The gateway couldn't reach TitleCat sign-in. Check again.");
    }
    const authorizationUrl = await step(gateway.start);
    if (!workspace) return authorizationUrl;
    const { redirect, state } = validateAuthorization(authorizationUrl);
    const { callbackUrl } = await step(() =>
      requestTitlecat<{ callbackUrl: string }>("/api/agent-tools/authorize", {
        method: "POST",
        body: { authorizationUrl },
      }),
    );
    const callback = parameters(callbackUrl, redirect, 2);
    if (callback.get("state") !== state || !callback.get("code")?.trim()) {
      throw agentToolsError("TitleCat didn't confirm this sign-in. Try again.");
    }
    await complete(callbackUrl);
    return null;
  };
  return { begin, complete };
}
