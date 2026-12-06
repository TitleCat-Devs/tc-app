import { useLocation, useNavigate } from "@tanstack/react-router";
import { CatIcon, CircleUserRoundIcon, LogInIcon, LogOutIcon } from "lucide-react";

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
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../components/ui/sidebar";
import { toastManager } from "../components/ui/toast";
import { isElectron } from "../env";
import { TITLECAT_URL } from "./titlecat-site/titlecatUrl";
import { fetchConnections } from "./titlecat/workspaceApi";
import { signOutOfTitlecat, startTitlecatSignIn } from "./titlecat/titlecatAdmin";
import { useTitlecatQuery, useTitlecatSignedIn } from "./useTitlecatQuery";

/** The app's one place to see and change the TitleCat account; sits with the sidebar's footer icons. */
export function PantherAccountMenu() {
  const signedIn = useTitlecatSignedIn();
  const returnTo = useLocation({ select: (location) => location.href });
  const label = signedIn ? "TitleCat account" : "Sign in with TitleCat";

  const signIn = () => {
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
          title: "Couldn’t reach TitleCat",
          description: "Check your connection and try again.",
        }),
    );
  };

  return (
    <SidebarMenuItem className="shrink-0">
      <Menu>
        <SharedTooltipTrigger
          render={
            <MenuTrigger render={<SidebarMenuButton size="icon" />} aria-label={label}>
              <CircleUserRoundIcon />
            </MenuTrigger>
          }
          label={label}
        />
        <MenuPopup side="top" align="start" className="min-w-56">
          {signedIn ? (
            <>
              <MenuGroup>
                <MenuGroupLabel>TitleCat</MenuGroupLabel>
                <SignedInIdentity />
              </MenuGroup>
              <OpenTitlecatItem />
              <MenuSeparator />
              <MenuItem onClick={signOutOfTitlecat}>
                <LogOutIcon />
                Sign out of TitleCat
              </MenuItem>
            </>
          ) : (
            <>
              <OpenTitlecatItem />
              <MenuSeparator />
              <MenuItem onClick={signIn}>
                <LogInIcon />
                Sign in with TitleCat
              </MenuItem>
            </>
          )}
        </MenuPopup>
      </Menu>
    </SidebarMenuItem>
  );
}

function SignedInIdentity() {
  const connections = useTitlecatQuery("panther-account", fetchConnections);
  return (
    <p className="truncate px-2 pb-1.5 text-sm text-foreground">
      {connections.status === "ready" ? connections.data.employee : "Signed in"}
    </p>
  );
}

/** Desktop embeds the TitleCat app on /titlecat; the web build can't frame it, so it opens a tab. */
function OpenTitlecatItem() {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  if (!isElectron) {
    return (
      <MenuItem render={<a href={TITLECAT_URL} target="_blank" rel="noreferrer" />}>
        <CatIcon />
        Open TitleCat
      </MenuItem>
    );
  }
  return (
    <MenuItem
      onClick={() => {
        if (isMobile) setOpenMobile(false);
        void navigate({ to: "/titlecat" });
      }}
    >
      <CatIcon />
      Open TitleCat
    </MenuItem>
  );
}
