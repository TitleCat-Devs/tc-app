import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { BotIcon, CircleCheckIcon } from "lucide-react";
import { useState } from "react";

import { AgentsSection, useWelcomeAgents } from "../../components/onboarding/WelcomePage";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../components/ui/collapsible";
import { Spinner } from "../../components/ui/spinner";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useEnvironment, usePrimaryEnvironment } from "../../state/environments";
import { expectsPrimaryEnvironment } from "../../state/shell";
import { TitlecatProjectRow } from "../project/TitlecatProjectRow";
import { useTitlecatProject } from "../project/titlecatProject";
import { isLocalAgentHost } from "./PantherAgentSetup";
import { TitlecatMcpRow } from "./TitlecatMcpRow";

interface AgentSettingsProps {
  readonly mode: "setup" | "settings";
  readonly signedIn: boolean;
}

export function AgentSettings({ mode, signedIn }: AgentSettingsProps) {
  const primary = usePrimaryEnvironment();
  const primaryId = primary?.environmentId ?? null;
  const { ref } = useTitlecatProject();
  const { scratchEnvironmentId } = useScratchProject();
  const environment = useEnvironment(
    ref?.environmentId ?? (expectsPrimaryEnvironment() ? primaryId : scratchEnvironmentId(null)),
  );
  return (
    <SettingsSection id="agent-sessions" title="Agent sessions" hideTitle={mode === "setup"}>
      {environment?.connection.phase === "connected" ? (
        <AgentRows
          key={environment.environmentId}
          mode={mode}
          signedIn={signedIn}
          environmentId={environment.environmentId}
          isPrimary={environment.environmentId === primaryId}
          label={environment.serverConfig?.hostname?.trim() || environment.label}
        />
      ) : (
        <SettingsRow
          title="AI agents"
          description="Connect a computer to set up an agent or check its access."
        />
      )}
      {signedIn &&
      primary?.connection.phase === "connected" &&
      environment?.environmentId !== primaryId &&
      isLocalAgentHost(primary) ? (
        <TitlecatMcpRow
          mode={mode}
          environmentId={primary.environmentId}
          label={primary.serverConfig?.hostname?.trim() || primary.label}
        />
      ) : null}
      <TitlecatProjectRow mode={mode} />
    </SettingsSection>
  );
}

function AgentRows({
  environmentId,
  label,
  isPrimary,
  mode,
  signedIn,
}: AgentSettingsProps & {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isPrimary: boolean;
}) {
  const { readyCount, found, checking } = useWelcomeAgents(environmentId);
  const [open, setOpen] = useState(false);
  const ready = readyCount > 0;
  return (
    <>
      <Collapsible open={open} onOpenChange={setOpen}>
        <SettingsRow
          title={
            <span className="inline-flex items-center gap-2">
              <BotIcon className="size-4 text-muted-foreground" />
              {isPrimary ? "AI agents" : `AI agents on ${label}`}
            </span>
          }
          description={
            ready
              ? undefined
              : "Connect an agent to ask questions, draft replies and work with files."
          }
          status={
            ready ? (
              <span className="inline-flex items-center gap-1.5">
                <CircleCheckIcon className="size-3.5 shrink-0 text-success" />
                Ready ·{" "}
                {found
                  .slice(0, readyCount)
                  .map((provider) => resolveProviderInstanceDisplayName(provider))
                  .join(", ")}
              </span>
            ) : checking ? (
              <span className="inline-flex items-center gap-1.5">
                <Spinner /> Checking available agents…
              </span>
            ) : null
          }
          control={
            mode === "settings" ? (
              <Button
                size="sm"
                variant="outline"
                render={<Link to="/settings/providers" search={{ machine: environmentId }} />}
              >
                Manage agents
              </Button>
            ) : (
              <CollapsibleTrigger render={<Button size="sm" variant="outline" />}>
                {open ? "Close agent setup" : ready ? "Review agents" : "Set up an agent"}
              </CollapsibleTrigger>
            )
          }
        />
        {mode === "setup" ? (
          <CollapsiblePanel animate={false}>
            <div className="px-3 sm:px-4">
              <AgentsSection
                environmentId={environmentId}
                label={label}
                isPrimary={isPrimary}
                onImportSourceEnabled={() => undefined}
              />
            </div>
          </CollapsiblePanel>
        ) : null}
      </Collapsible>
      {mode === "settings" || (signedIn && ready) ? (
        <TitlecatMcpRow mode={mode} environmentId={environmentId} label={label} />
      ) : null}
    </>
  );
}
