import { useState } from "react";

import { Checkbox } from "../../components/ui/checkbox";
import { usePrimaryEnvironment } from "../../state/environments";
import { withdrawPendingAgentConsent } from "../titlecat/titlecatAdmin";
import { isLocalAgentHost } from "./PantherAgentSetup";
import { titlecatMcpPlan } from "./titlecatMcp";

export const GATEWAY_NOTICE =
  "This enables the MCP gateway for all HTTP tools. Other tools may ask you to sign in again.";

export function useAgentAccessChoice() {
  const primary = usePrimaryEnvironment();
  const [include, setInclude] = useState(true);
  const config = primary?.serverConfig;
  const plan =
    config && isLocalAgentHost(primary)
      ? titlecatMcpPlan(config.settings, config.managedPolicy)
      : null;
  const available = plan?.kind === "enable" || plan?.kind === "ready";
  return {
    includeTools: available && include,
    available,
    choice: available ? (
      <label className="inline-flex max-w-xl cursor-pointer items-start gap-2 text-left text-pretty text-xs leading-normal text-muted-foreground">
        <Checkbox
          variant="contrast"
          checked={include}
          onCheckedChange={(checked) => {
            if (!checked) withdrawPendingAgentConsent();
            setInclude(checked);
          }}
        />
        <span>
          <span className="mb-0.5 block text-sm leading-4 font-medium text-foreground">
            Let agents on this computer use TitleCat
          </span>
          With access, agents can ask Kit, use company records and act through your connected
          accounts.
          {plan.kind === "enable" && plan.patch.mcpGatewayEnabled ? (
            <span className="block">{GATEWAY_NOTICE}</span>
          ) : null}
        </span>
      </label>
    ) : null,
  };
}
