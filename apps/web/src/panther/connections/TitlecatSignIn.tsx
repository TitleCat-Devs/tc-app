import { useLocation } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { isElectron } from "../../env";
import { usePrimaryEnvironment } from "../../state/environments";
import pantherMark from "../panther-mark-64.png";
import { startTitlecatSignIn } from "../titlecat/titlecatAdmin";
import { hasLocalAgentBootstrap, isLocalAgentHost, titlecatMcpPlan } from "./titlecatMcp";

export function PantherEntry({ children }: { readonly children: ReactNode }) {
  return (
    <main className="flex h-dvh min-w-0 flex-col overflow-y-auto scrollbar-gutter-both bg-background text-foreground">
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <div className="m-auto flex w-full max-w-sm flex-col items-center px-6 py-10 text-center">
        <img alt="" src={pantherMark} className="mb-5 size-14 rounded-xl" />
        {children}
      </div>
    </main>
  );
}

export function TitlecatSignIn() {
  const returnTo = useLocation({ select: (location) => location.href });
  const primary = usePrimaryEnvironment();
  const local = primary ? isLocalAgentHost(primary) : hasLocalAgentBootstrap();
  const config = primary?.serverConfig;
  const plan = local && config ? titlecatMcpPlan(config.settings, config.managedPolicy) : null;
  const includeTools =
    local &&
    (!plan || plan.kind === "enable" || plan.kind === "ready") &&
    config?.settings.mcpServers.titlecat?.enabled !== false;
  const [phase, setPhase] = useState<"idle" | "starting" | "external" | "failed">("idle");
  const signIn = () => {
    setPhase("starting");
    startTitlecatSignIn(returnTo, includeTools).then(
      (result) => setPhase(result === "external" ? "external" : "starting"),
      () => setPhase("failed"),
    );
  };

  return (
    <PantherEntry>
      <h1 className="text-balance text-2xl font-semibold tracking-tight">
        {phase === "external" ? "Continue in your browser" : "Welcome to Panther"}
      </h1>
      {phase === "external" ? (
        <p role="status" className="mt-2 text-pretty text-sm text-muted-foreground">
          Panther will reopen when you finish.
        </p>
      ) : includeTools ? (
        <p className="mt-2 text-pretty text-sm text-muted-foreground">
          Signing in lets agents on this computer use TitleCat and your connected accounts.
        </p>
      ) : null}
      <Button
        className="mt-6"
        size="lg"
        variant={phase === "external" ? "outline" : "default"}
        disabled={phase === "starting"}
        onClick={signIn}
      >
        {phase === "starting" ? <Spinner /> : null}
        {phase === "external" ? "Reopen sign-in" : "Sign in with TitleCat"}
        {isElectron && phase !== "starting" ? <ArrowUpRightIcon /> : null}
      </Button>
      {phase === "failed" ? (
        <p className="mt-3 text-pretty text-sm text-destructive-foreground" role="alert">
          Couldn’t start TitleCat sign-in. Check your connection and try again.
        </p>
      ) : null}
    </PantherEntry>
  );
}
