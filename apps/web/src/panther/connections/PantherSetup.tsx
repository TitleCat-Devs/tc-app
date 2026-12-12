import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { InboxIcon, SearchIcon } from "lucide-react";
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
import { TitlecatIdentity, TitlecatSignIn } from "./TitlecatAccount";
import { useConnections } from "./connections";
import { completeSetup } from "./setupState";

export function PantherSetup() {
  const navigate = useNavigate();
  const connections = useConnections();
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

  const exit = (
    <Button
      variant={signedIn ? "default" : "ghost-muted"}
      onClick={finish}
      aria-keyshortcuts="Escape"
    >
      {fromSettings ? "Back to Accounts" : signedIn ? "Open Panther" : "Skip for now"}
    </Button>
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
          <div className="mx-auto flex w-full max-w-[44rem] flex-col gap-7 px-3 pt-7 pb-8 sm:px-6 sm:pt-12">
            <header>
              <PantherWordmark onBackdrop={false} />
              <h1 className="mt-4 text-balance text-2xl font-semibold tracking-tight text-foreground">
                {signedIn ? "Your workspace is ready" : "Welcome"}
              </h1>
              {signedIn ? (
                <>
                  <div className="mt-1.5 text-sm leading-4 text-muted-foreground">
                    <TitlecatIdentity
                      employee={connections.status === "ready" ? connections.data.employee : null}
                    />
                  </div>
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    {exit}
                    <div className="flex flex-wrap items-center">
                      <Button
                        variant="ghost"
                        render={
                          <Link
                            to="/mail"
                            search={{ mailbox: "crm" }}
                            replace
                            onClick={completeSetup}
                          />
                        }
                      >
                        <InboxIcon /> Read shared mail
                      </Button>
                      <Button
                        variant="ghost"
                        render={<Link to="/crm/companies" replace onClick={completeSetup} />}
                      >
                        <SearchIcon /> Find customers
                      </Button>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <p className="mt-1.5 mb-4 text-pretty text-sm text-muted-foreground">
                    Your TitleCat account is all you need to read shared mail and find customers.
                  </p>
                  <TitlecatSignIn>{exit}</TitlecatSignIn>
                </>
              )}
            </header>
            <AccountRows mode="setup" />
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
