import type { ComponentProps, ReactNode } from "react";
import { SidebarUpdateControl } from "../components/sidebar/SidebarUpdatePill";
import { SidebarThreadUndoNotice } from "../components/sidebar/SidebarThreadUndoNotice";
import { SidebarFooter, SidebarMenu, useSidebarMobile } from "../components/ui/sidebar";
import { cn } from "../lib/utils";
import { PantherAccountMenu } from "./PantherAccountMenu";

export function PantherSidebarFooter({
  className,
  ...props
}: ComponentProps<typeof SidebarFooter>) {
  const { isMobile } = useSidebarMobile();
  return (
    <SidebarFooter
      className={cn(className, !isMobile && "md:hidden md:has-[>*:not(:empty)]:flex")}
      {...props}
    />
  );
}

// Undo and host notices belong to the thread list even when the utilities move to the rail.
export function SidebarNotices() {
  return (
    <SidebarMenu className="flex-row items-center empty:hidden">
      <SidebarThreadUndoNotice />
    </SidebarMenu>
  );
}

export function RailUtilities({
  back,
  settings,
  usage,
  issues,
  pullRequests,
}: {
  back: ReactNode;
  settings: ReactNode;
  usage: ReactNode;
  issues: ReactNode;
  pullRequests: ReactNode;
}) {
  return (
    <SidebarMenu className="items-center [&>li]:mx-auto [&>li]:flex-none">
      {back ?? (
        <>
          {pullRequests}
          {issues}
        </>
      )}
      <SidebarUpdateControl vertical />
      {back ? null : (
        <>
          {usage}
          {settings}
        </>
      )}
      <PantherAccountMenu side="right" />
    </SidebarMenu>
  );
}
