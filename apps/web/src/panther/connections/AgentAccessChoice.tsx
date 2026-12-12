import { useState } from "react";

import { Checkbox } from "../../components/ui/checkbox";
import { usePrimaryEnvironment } from "../../state/environments";
import { withdrawPendingAgentConsent } from "../titlecat/titlecatAdmin";
import { isLocalAgentHost } from "./PantherAgentSetup";
import { titlecatMcpPlan } from "./titlecatMcp";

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
      <label className="inline-flex max-w-sm cursor-pointer items-start gap-2 text-left text-xs leading-5 text-muted-foreground">
        <Checkbox
          checked={include}
          onCheckedChange={(checked) => {
            if (!checked) withdrawPendingAgentConsent();
            setInclude(checked);
          }}
        />
        <span>
          <span className="block font-medium text-foreground">
            Let agents on this computer use TitleCat
          </span>
          Agents can ask Kit and work with company records as you.
          {plan.kind === "enable" && plan.patch.mcpGatewayEnabled
            ? " Turns on the MCP gateway for all HTTP tools. Other tools may ask you to sign in again."
            : null}
        </span>
      </label>
    ) : null,
  };
}
