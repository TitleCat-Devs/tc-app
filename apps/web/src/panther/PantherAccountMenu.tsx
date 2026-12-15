import { useNavigate } from "@tanstack/react-router";
import { CircleUserRoundIcon, LogOutIcon, PlugIcon } from "lucide-react";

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
import { isChromeSidePanel } from "./chrome-extension/runtime";
import { useCachedEmployee, useConnections } from "./connections/connections";
import { PersonAvatar } from "./people/PersonAvatar";
import { useTitlecatSignOut } from "./connections/DisconnectAgentTools";

/** The app's one place to see and change the TitleCat account; sits with the sidebar's footer icons. */
export function PantherAccountMenu({ side = "top" }: { readonly side?: "top" | "right" }) {
  const employee = useCachedEmployee();
  const navigate = useNavigate();
  const openAccounts = () => void navigate({ to: "/settings/accounts" });
  const label = "TitleCat account";

  const signOut = useTitlecatSignOut();
  if (isChromeSidePanel()) return null;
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
