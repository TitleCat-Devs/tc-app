import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts";
import { Link, useBlocker, useLocation, useNavigate } from "@tanstack/react-router";
import { BotIcon, PlugIcon, SettingsIcon } from "lucide-react";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";

import { isShellLessPage } from "../../components/sidebar/mainAppLocation";
import { Button } from "../../components/ui/button";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { isEditableFocused } from "../../lib/editableFocus";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { registerCommands } from "../../shortcuts/dispatcher";
import { useEnvironmentScopeDenied } from "../../state/session";
import { expectsPrimaryEnvironment } from "../../state/shell";
import { PantherWordmark } from "../PantherWordmark";
import { overlayOwnsKeys } from "../pageShortcuts";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { AccountRows } from "./AccountRows";
import { AgentRow, useAgentMachine, useAgentReadiness } from "./AgentSettings";
import { ConnectionGroup, ConnectionRow } from "./ConnectionLayout";
import { PantherAgentSetup } from "./PantherAgentSetup";
import { TitlecatAccount } from "./TitlecatAccount";
import { GatewayRow, useVerifiedGateway } from "./TitlecatMcpRow";
import { useConnections } from "./connections";
import { completeSetup, setupNeeded, setupSupportRoute } from "./setupState";

function RequiredSteps({
  agentReady = false,
  toolsReady = false,
  limited = false,
  children,
}: {
  readonly agentReady?: boolean;
  readonly toolsReady?: boolean;
  readonly limited?: boolean;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const connections = useConnections();
  const verified = connections.status === "ready" && Boolean(connections.data.employee.trim());
  const ready = verified && agentReady && toolsReady;
  const canOpen = ready || (verified && limited);
  const fromSettings = useLocation({ select: (location) => location.hash === "accounts" });
  const back = () => void navigate({ to: "/settings/accounts", replace: true });
  useBlocker({
    shouldBlockFn: ({ next }) =>
      setupNeeded() &&
      next.pathname !== "/setup" &&
      !setupSupportRoute(next.pathname) &&
      !isShellLessPage(next.pathname) &&
      !(canOpen && next.pathname === "/home"),
    enableBeforeUnload: false,
  });
  const finish = () => {
    if (!canOpen) return;
    if (ready) completeSetup();
    void navigate({ to: "/home", replace: true });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape can return to Accounts without recording a completed setup.
  useEffect(() => {
    if (!fromSettings) return;
    return registerCommands(
      {},
      {
        observe(event, consumed) {
          if (consumed || event.key !== "Escape" || event.repeat || event.isComposing) return;
          if (overlayOwnsKeys(event) || isEditableFocused(event.target)) return;
          event.preventDefault();
          void navigate({ to: "/settings/accounts", replace: true });
        },
      },
    );
  }, [fromSettings, navigate]);

  return (
    <>
      <header className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <PantherWordmark onBackdrop={false} />
          {fromSettings ? (
            <Button variant="ghost-muted" size="sm" onClick={back} aria-keyshortcuts="Escape">
              Back to Accounts
            </Button>
          ) : (
            <Button variant="ghost-muted" size="sm" render={<Link to="/settings/accounts" />}>
              <SettingsIcon /> Settings
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1
            className="text-balance text-2xl font-semibold tracking-tight text-foreground"
            aria-live="polite"
          >
            {ready ? "Your workspace is ready" : "Set up Panther"}
          </h1>
          {!fromSettings || setupNeeded() ? (
            <Button disabled={!canOpen} variant={canOpen ? "default" : "outline"} onClick={finish}>
              Open Panther
            </Button>
          ) : null}
        </div>
        {limited && !ready ? (
          <p className="text-pretty text-sm text-muted-foreground">
            This connection has limited agent access. You can open the workspace after signing in
            and finish setup on a computer with access.
          </p>
        ) : null}
      </header>
      <ConnectionGroup
        title="Required"
        action={
          <span className="text-xs text-muted-foreground">
            {[verified, agentReady, toolsReady].filter(Boolean).length} of 3 complete
          </span>
        }
      >
        <TitlecatAccount setup />
        {children}
      </ConnectionGroup>
    </>
  );
}

function ConnectedSteps(machine: NonNullable<ReturnType<typeof useAgentMachine>["machine"]>) {
  const signedIn = useTitlecatSignedIn();
  const { environmentId } = machine;
  const agents = useAgentReadiness(machine);
  const gateway = useVerifiedGateway(environmentId, signedIn);
  const runDenied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const manageDenied = useEnvironmentScopeDenied(environmentId, AuthProvidersManageScope);
  const writeDenied = useEnvironmentScopeDenied(environmentId, AuthSettingsWriteScope);
  const toolsRestricted =
    gateway.plan?.kind === "locked" || (writeDenied && gateway.plan?.kind === "enable");
  const limited = runDenied || manageDenied || (toolsRestricted && agents.ready.length > 0);
  return (
    <RequiredSteps
      agentReady={agents.ready.length > 0}
      toolsReady={gateway.connected}
      limited={limited}
    >
      {signedIn ? (
        <GatewayRow
          mode="setup"
          environmentId={environmentId}
          label={machine.label}
          gateway={gateway}
        />
      ) : (
        <ConnectionRow
          icon={PlugIcon}
          title="TitleCat tools for agents"
          description="Sign in with TitleCat to verify agent access."
        />
      )}
      <AgentRow mode="setup" {...machine} agents={agents} />
    </RequiredSteps>
  );
}

export function PantherSetup() {
  const { machine } = useAgentMachine();
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, "Set up Panther")}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <PantherAgentSetup />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-5 px-3 pt-5 pb-8 sm:px-6 sm:pt-8">
            {machine ? (
              <ConnectedSteps key={`${machine.environmentId}:${epoch}`} {...machine} />
            ) : (
              <RequiredSteps limited={!expectsPrimaryEnvironment()}>
                <ConnectionRow
                  icon={PlugIcon}
                  title="TitleCat tools for agents"
                  description="Connect a computer to verify agent access."
                />
                <ConnectionRow
                  icon={BotIcon}
                  title="AI agents"
                  description="Connect a computer in Settings to set up an agent."
                />
              </RequiredSteps>
            )}
            <AccountRows mode="setup" />
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
