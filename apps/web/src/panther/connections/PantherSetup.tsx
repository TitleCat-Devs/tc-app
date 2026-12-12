import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

import { Button } from "../../components/ui/button";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { isEditableFocused } from "../../lib/editableFocus";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { registerCommands } from "../../shortcuts/dispatcher";
import { PantherWordmark } from "../PantherWordmark";
import { overlayOwnsKeys } from "../pageShortcuts";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { AccountRows } from "./AccountRows";
import { completeSetup } from "./setupState";

export function PantherSetup() {
  const navigate = useNavigate();
  const signedIn = useTitlecatSignedIn();
  const fromSettings = useLocation({ select: (location) => location.hash === "accounts" });
  const finish = () => {
    completeSetup();
    void navigate({ to: fromSettings ? "/settings/accounts" : "/home", replace: true });
  };
  const dismiss = useEffectEvent(finish);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leave setup on Escape only after dialogs and input fields have had a chance to handle it
  useEffect(
    () =>
      registerCommands(
        {},
        {
          observe(event, consumed) {
            if (consumed || event.key !== "Escape" || event.repeat || event.isComposing) return;
            if (overlayOwnsKeys(event) || isEditableFocused(event.target)) return;
            event.preventDefault();
            dismiss();
          },
        },
      ),
    [],
  );

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, "Set up Panther")}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-7 px-4 pt-8 sm:px-6 sm:pt-14">
            <header>
              <PantherWordmark onBackdrop={false} />
              <h1 className="mt-4 text-2xl font-semibold tracking-tight text-foreground">
                {signedIn ? "Your workspace is ready" : "Welcome"}
              </h1>
              <p className="mt-1.5 text-pretty text-sm text-muted-foreground">
                {signedIn
                  ? "Connect the services you use, or go straight to work."
                  : "Sign in to see customer records, shared mail and your team’s work."}
              </p>
            </header>
            <AccountRows mode="setup" />
            <footer className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t border-border/60 bg-background pt-4 pb-6">
              <p className="text-xs text-muted-foreground">
                You can always return to Settings → Accounts.
              </p>
              <Button
                variant={signedIn || fromSettings ? "default" : "outline"}
                onClick={finish}
                aria-keyshortcuts="Escape"
              >
                {fromSettings ? "Back to Accounts" : signedIn ? "Open Panther" : "Skip for now"}
              </Button>
            </footer>
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
