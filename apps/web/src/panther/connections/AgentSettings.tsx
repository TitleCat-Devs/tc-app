import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  AuthOrchestrationOperateScope,
  resolveProjectProviderInstanceEnabled,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { BotIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useState } from "react";

import { AgentsSection, useWelcomeAgents } from "../../components/onboarding/WelcomePage";
import { useSettingsProjectGroups } from "../../components/settings/useSettingsProjectGroups";
import { Button } from "../../components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../components/ui/collapsible";
import { Spinner } from "../../components/ui/spinner";
import { useScratchProject } from "../../hooks/useScratchProject";
import { welcomeAgentState } from "../../onboarding/welcomePage.logic";
import { useEnvironment, usePrimaryEnvironment } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { expectsPrimaryEnvironment } from "../../state/shell";
import { useTitlecatProject } from "../project/titlecatProject";
import { ConnectionRow, ConnectionStatus } from "./ConnectionLayout";
import { isLocalAgentHost } from "./PantherAgentSetup";
import { TitlecatMcpRow } from "./TitlecatMcpRow";

export function useAgentMachine() {
  const primary = usePrimaryEnvironment();
  const primaryId = primary?.environmentId ?? null;
  const { ref } = useTitlecatProject();
  const { scratchEnvironmentId } = useScratchProject();
  const environment = useEnvironment(
    ref?.environmentId ?? (expectsPrimaryEnvironment() ? primaryId : scratchEnvironmentId(null)),
  );
  const machine =
    environment?.connection.phase === "connected"
      ? {
          environmentId: environment.environmentId,
          projectId: ref?.projectId ?? null,
          isPrimary: environment.environmentId === primaryId,
          label: environment.serverConfig?.hostname?.trim() || environment.label,
        }
      : null;
  return { primary, machine };
}

export function AgentSettings({ signedIn }: { readonly signedIn: boolean }) {
  const { primary, machine } = useAgentMachine();
  return (
    <>
      {machine ? (
        <AgentRows key={machine.environmentId} {...machine} />
      ) : (
        <ConnectionRow
          icon={BotIcon}
          title="AI agents"
          description="Connect a computer to use an agent for questions and drafts."
        />
      )}
      {signedIn &&
      primary?.connection.phase === "connected" &&
      machine?.environmentId !== primary.environmentId &&
      isLocalAgentHost(primary) ? (
        <TitlecatMcpRow
          mode="settings"
          environmentId={primary.environmentId}
          label={primary.serverConfig?.hostname?.trim() || primary.label}
        />
      ) : null}
    </>
  );
}

interface Machine {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly label: string;
  readonly isPrimary: boolean;
}

function AgentRows(machine: Machine) {
  const agents = useAgentReadiness(machine);
  return (
    <>
      <AgentRow mode="settings" {...machine} agents={agents} />
      <TitlecatMcpRow mode="settings" environmentId={machine.environmentId} label={machine.label} />
    </>
  );
}

export function useAgentReadiness({ environmentId, projectId }: Machine) {
  const { firstClass, found, available, checking, serverConfig } = useWelcomeAgents(environmentId);
  const canRun = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const settings = serverConfig?.settings;
  const overrides = projectId
    ? settings?.projectSettingsOverrides[projectId]?.providerInstances
    : null;
  const projectScoped = Object.keys(overrides ?? {}).length > 0;
  // Welcome groups agents by machine, so a project-only instance can be under More agents.
  const ready =
    canRun && settings
      ? [...firstClass, ...found, ...(projectScoped ? available : [])].filter((provider) => {
          if (provider.instanceId === "devReplay") return false;
          if (!projectScoped) return welcomeAgentState(provider, settings) === "ready";
          const enabled = resolveProjectProviderInstanceEnabled(
            settings,
            projectId,
            provider.instanceId,
          );
          return enabled && welcomeAgentState({ ...provider, enabled }, null) === "ready";
        })
      : [];
  return { ready, checking, canRun, projectScoped };
}

function ProjectAgents({
  environmentId,
  projectId,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly children: string;
}) {
  const groups = useSettingsProjectGroups();
  for (const group of groups) {
    const checkout = group.memberProjects.find(
      (member) => member.environmentId === environmentId && member.id === projectId,
    );
    if (checkout) {
      return (
        <Button
          size="sm"
          variant="outline"
          render={
            <Link
              to="/settings/providers"
              search={{
                machine: environmentId,
                project: group.projectKey,
                checkout: checkout.physicalProjectKey,
              }}
            />
          }
        >
          {children}
        </Button>
      );
    }
  }
  return null;
}

export function AgentRow({
  environmentId,
  projectId,
  label,
  isPrimary,
  mode,
  agents,
}: Machine & {
  readonly mode: "settings" | "setup";
  readonly agents: ReturnType<typeof useAgentReadiness>;
}) {
  const { checking, canRun } = agents;
  const [open, setOpen] = useState(false);
  const ready = agents.ready.length > 0;
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <ConnectionRow
        icon={BotIcon}
        title={isPrimary ? "AI agents" : `AI agents on ${label}`}
        description={
          agents.projectScoped && !ready && !checking && canRun
            ? "Enable an agent for this project or choose another folder."
            : ready || checking || !canRun
              ? null
              : "Connect one agent to ask questions, draft replies and work with files."
        }
        status={
          ready ? (
            <ConnectionStatus tone="ok">
              Ready ·{" "}
              {agents.ready
                .map((provider) => resolveProviderInstanceDisplayName(provider))
                .join(", ")}
            </ConnectionStatus>
          ) : checking ? (
            <span role="status" className="flex items-center gap-1.5">
              <Spinner /> Checking available agents…
            </span>
          ) : !canRun ? (
            <ConnectionStatus tone="warn">This connection can’t run agents.</ConnectionStatus>
          ) : null
        }
        control={
          agents.projectScoped && projectId ? (
            <ProjectAgents environmentId={environmentId} projectId={projectId}>
              {mode === "settings" ? "Manage agents" : ready ? "Review agents" : "Set up an agent"}
            </ProjectAgents>
          ) : mode === "settings" ? (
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
      {mode === "setup" && !agents.projectScoped ? (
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
  );
}
