import { usePrimaryEnvironment } from "../../state/environments";
import { useAutomaticAgentAccess } from "./agentSetupIntent";
import { hasLocalAgentBootstrap, isLocalAgentHost, titlecatMcpPlan } from "./titlecatMcp";

export const GATEWAY_NOTICE =
  "This enables the MCP gateway for all HTTP tools. Other tools may ask you to sign in again.";

export function useAgentAccessChoice() {
  const primary = usePrimaryEnvironment();
  const automatic = useAutomaticAgentAccess();
  const config = primary?.serverConfig;
  const local = primary ? isLocalAgentHost(primary) : hasLocalAgentBootstrap();
  const plan = config && local ? titlecatMcpPlan(config.settings, config.managedPolicy) : null;
  const available = local && (!plan || plan.kind === "enable" || plan.kind === "ready");
  const includeTools =
    available && automatic && config?.settings.mcpServers.titlecat?.enabled !== false;
  return {
    includeTools,
    available,
    choice: includeTools ? (
      <p className="max-w-xl text-pretty text-xs leading-normal text-muted-foreground">
        Signing in also lets agents on this computer ask Kit and use your TitleCat records and
        connected accounts.
        {!plan ? (
          <span className="block">
            When this computer connects, Panther will enable the MCP gateway if allowed. Other HTTP
            tools may ask you to sign in again.
          </span>
        ) : plan.kind === "enable" && plan.patch.mcpGatewayEnabled ? (
          <span className="block">{GATEWAY_NOTICE}</span>
        ) : null}
      </p>
    ) : null,
  };
}
