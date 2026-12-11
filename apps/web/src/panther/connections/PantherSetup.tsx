import { useNavigate } from "@tanstack/react-router";

import { Button } from "../../components/ui/button";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { PantherWordmark } from "../PantherWordmark";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { AccountRows } from "./AccountRows";
import { useConnections } from "./connections";
import { completeSetup } from "./setupState";

/** First-run onboarding: sign in to TitleCat, connect Google and Slack, and pick the TitleCat project. */
export function PantherSetup() {
  const navigate = useNavigate();
  const signedIn = useTitlecatSignedIn();
  const connections = useConnections();
  const allConnected =
    connections.status === "ready" &&
    connections.data.google.connected &&
    connections.data.slack.connected;
  const finish = () => {
    completeSetup();
    void navigate({ to: "/home", replace: true });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, "Set up Panther")}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col gap-8 px-6 pt-12 pb-8 sm:pt-20">
            <div className="space-y-3">
              <PantherWordmark onBackdrop={false} />
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                Set up Panther
              </h1>
              <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                Panther works as you in TitleCat, Google and Slack, and its agents work in your
                TitleCat checkout. Set them up once here. You can change any of them later in
                Settings, under Accounts.
              </p>
            </div>
            <AccountRows mode="setup" />
            <div className="flex items-center justify-end gap-2">
              {allConnected ? null : (
                <Button variant="ghost-muted" onClick={finish}>
                  Skip for now
                </Button>
              )}
              <Button disabled={!signedIn} onClick={finish}>
                Open Panther
              </Button>
            </div>
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
