import { useLocation, useNavigate } from "@tanstack/react-router";
import { CircleUserRoundIcon, LogInIcon, LogOutIcon, PlugIcon } from "lucide-react";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../components/ui/sidebar";
import { toastManager } from "../components/ui/toast";
import { useCachedEmployee, useConnections } from "./connections/connections";
import { PersonAvatar } from "./people/PersonAvatar";
import { useAgentAccessChoice } from "./connections/AgentAccessChoice";
import { useTitlecatSignOut } from "./connections/DisconnectAgentTools";
import { startTitlecatSignIn } from "./titlecat/titlecatAdmin";
import { useTitlecatSignedIn } from "./useTitlecatQuery";

/** The app's one place to see and change the TitleCat account; sits with the sidebar's footer icons. */
export function PantherAccountMenu({ side = "top" }: { readonly side?: "top" | "right" }) {
  const signedIn = useTitlecatSignedIn();
  const employee = useCachedEmployee();
  const returnTo = useLocation({ select: (location) => location.href });
  const navigate = useNavigate();
  const openAccounts = () => void navigate({ to: "/settings/accounts" });
  const label = signedIn ? "TitleCat account" : "Sign in with TitleCat";

  const signOut = useTitlecatSignOut();
  const { available } = useAgentAccessChoice();
  const signIn = () => {
    if (available) return openAccounts();
    startTitlecatSignIn(returnTo).then(
      (result) => {
        if (result === "external") {
          toastManager.add({
            type: "info",
            title: "Finish signing in in your browser",
            description: "Panther opens again when TitleCat sends you back.",
          });
        }
      },
      () =>
        toastManager.add({
          type: "error",
          title: "Couldn’t start TitleCat sign-in",
          description: "Check your browser and connection, then try again.",
        }),
    );
  };

  return (
    <SidebarMenuItem className="shrink-0">
      <Menu>
        <SharedTooltipTrigger
          render={
            <MenuTrigger render={<SidebarMenuButton size="icon" />} aria-label={label}>
              {employee ? <PersonAvatar name={employee} size="md" /> : <CircleUserRoundIcon />}
            </MenuTrigger>
          }
          label={employee ?? label}
          side={side}
        />
        <MenuPopup side={side} align={side === "right" ? "end" : "start"} className="min-w-56">
          {signedIn ? (
            <>
              <MenuGroup>
                <MenuGroupLabel>TitleCat</MenuGroupLabel>
                <SignedInIdentity />
              </MenuGroup>
              <MenuSeparator />
              <MenuItem onClick={openAccounts}>
                <PlugIcon />
                Accounts and connections
              </MenuItem>
              <MenuItem onClick={signOut}>
                <LogOutIcon />
                Sign out of TitleCat
              </MenuItem>
            </>
          ) : (
            <>
              <MenuItem onClick={signIn}>
                <LogInIcon />
                Sign in with TitleCat
              </MenuItem>
              <MenuItem onClick={openAccounts}>
                <PlugIcon />
                Accounts and connections
              </MenuItem>
            </>
          )}
        </MenuPopup>
      </Menu>
    </SidebarMenuItem>
  );
}

function SignedInIdentity() {
  const connections = useConnections();
  return (
    <p className="truncate px-2 pb-1.5 text-sm text-foreground">
      {connections.status === "ready" ? connections.data.employee : "Signed in"}
    </p>
  );
}
