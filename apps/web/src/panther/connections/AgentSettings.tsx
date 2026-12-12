import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { BotIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useState } from "react";

import { AgentsSection, useWelcomeAgents } from "../../components/onboarding/WelcomePage";
import { Button } from "../../components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../components/ui/collapsible";
import { Spinner } from "../../components/ui/spinner";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useEnvironment, usePrimaryEnvironment } from "../../state/environments";
import { expectsPrimaryEnvironment } from "../../state/shell";
import { useTitlecatProject } from "../project/titlecatProject";
import { ConnectionRow, ConnectionStatus } from "./ConnectionLayout";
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
    <>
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
        <ConnectionRow
          icon={BotIcon}
          title="AI agents"
          description="Connect a computer to use an agent for questions and drafts."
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
    </>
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
        <ConnectionRow
          icon={BotIcon}
          title={isPrimary ? "AI agents" : `AI agents on ${label}`}
          description={
            ready || checking
              ? null
              : "Ask questions, draft replies and work with files using your preferred agent."
          }
          status={
            ready ? (
              <ConnectionStatus tone="ok">
                Ready ·{" "}
                {found
                  .slice(0, readyCount)
                  .map((provider) => resolveProviderInstanceDisplayName(provider))
                  .join(", ")}
              </ConnectionStatus>
            ) : checking ? (
              <span role="status" className="flex items-center gap-1.5">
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
                {open ? <ChevronUpIcon /> : <ChevronDownIcon />}
              </CollapsibleTrigger>
            )
          }
        />
        {mode === "setup" ? (
          <CollapsiblePanel animate={false}>
            <div className="border-t border-border/60 bg-muted/40 px-3 py-3 sm:px-4">
              <p className="text-pretty text-xs text-muted-foreground">
                Choose an agent you already use. Your provider may charge for usage.
              </p>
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
