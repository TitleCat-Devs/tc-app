import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  CalendarIcon,
  CircleDotIcon,
  HourglassIcon,
  InboxIcon,
  LayoutGridIcon,
  type LucideIcon,
  MailIcon,
  MessageCircleQuestionIcon,
  VideoIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../../components/ui/sidebar";
import { useNowMinute } from "../../hooks/useNowMinute";
import { unreadBadge } from "../mail/mailModel";
import { useHomeAttention, useHomeCalendarEvents, useHomeUnreadInbox } from "./homeData";
import {
  ATTENTION_GROUP_IDS,
  GROUP_TITLES,
  upcomingEvents,
  type AttentionGroupId,
} from "./homeLogic";

const GROUP_ICONS: Record<AttentionGroupId, LucideIcon> = {
  decision: MessageCircleQuestionIcon,
  replies: MailIcon,
  tasks: CircleDotIcon,
  waiting: HourglassIcon,
};

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

function GroupLabel({ children }: { readonly children: ReactNode }) {
  return (
    <h3 className="px-(--sidebar-row-content-inset) pt-1 pb-1.5 font-medium text-sidebar-muted-foreground text-xs">
      {children}
    </h3>
  );
}

function Count({ value }: { readonly value: number | string | null }) {
  if (value === null || value === 0) return null;
  return (
    <span className="shrink-0 text-sidebar-muted-foreground text-xs tabular-nums">{value}</span>
  );
}

/** Home's views, today's agenda and inbox in the app sidebar, beside the overview page. */
export function HomeSectionNav() {
  const navigate = useNavigate();
  const view = useSearch({ strict: false, select: (search) => search.view });
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const attention = useHomeAttention();
  const counts = new Map(
    attention.status === "ready"
      ? attention.data.map((group) => [group.id, group.items.length] as const)
      : [],
  );
  // Once loaded, empty groups leave the nav; the open one stays so the selection never vanishes.
  const shownGroups = ATTENTION_GROUP_IDS.filter(
    (id) => attention.status !== "ready" || counts.has(id) || view === id,
  );
  const go = (to: "/home" | "/mail" | "/calendar", search?: { view: AttentionGroupId }) => {
    if (isMobile) setOpenMobile(false);
    void navigate(search ? { to, search } : { to });
  };

  return (
    <>
      <SidebarGroup>
        <SidebarMenu aria-label="Home">
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={view === undefined}
              aria-current={view === undefined ? "page" : undefined}
              onClick={() => go("/home")}
            >
              <LayoutGridIcon />
              <span>Overview</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
      {shownGroups.length === 0 ? null : (
        <SidebarGroup>
          <GroupLabel>Attention</GroupLabel>
          <SidebarMenu aria-label="Attention">
            {shownGroups.map((id) => {
              const Icon = GROUP_ICONS[id];
              const active = view === id;
              return (
                <SidebarMenuItem key={id}>
                  <SidebarMenuButton
                    isActive={active}
                    aria-current={active ? "page" : undefined}
                    onClick={() => go("/home", { view: id })}
                  >
                    <Icon />
                    <span className="min-w-0 flex-1 truncate">{GROUP_TITLES[id]}</span>
                    <Count value={attention.status === "ready" ? (counts.get(id) ?? 0) : null} />
                  </SidebarMenuButton>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarGroup>
      )}
      <TodayGroup onOpen={go} />
    </>
  );
}

function TodayGroup({ onOpen }: { readonly onOpen: (to: "/mail" | "/calendar") => void }) {
  const now = new Date(`${useNowMinute()}Z`);
  const events = useHomeCalendarEvents();
  const unread = useHomeUnreadInbox();
  const disconnected =
    (events.status === "ready" && !events.data.connected) ||
    (unread.status === "ready" && !unread.data.connected);
  if (events.status === "signed-out" || disconnected) return null;
  const upcoming =
    events.status === "ready" && events.data.connected ? upcomingEvents(events.data.data, now) : [];
  return (
    <SidebarGroup>
      <GroupLabel>Today</GroupLabel>
      <SidebarMenu aria-label="Today">
        {upcoming.map((event) => (
          <SidebarMenuItem key={event.id}>
            <div className="flex items-center gap-1">
              <SidebarMenuButton className="min-w-0 flex-1" onClick={() => onOpen("/calendar")}>
                <span className="w-14 shrink-0 text-sidebar-muted-foreground text-xs tabular-nums">
                  {event.allDay || event.start === null
                    ? "All day"
                    : timeFormat.format(event.start)}
                </span>
                <span className="min-w-0 flex-1 truncate">{event.title}</span>
              </SidebarMenuButton>
              {event.joinUrl ? (
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`Join ${event.title}`}
                  render={<a href={event.joinUrl} target="_blank" rel="noreferrer" />}
                >
                  <VideoIcon />
                </Button>
              ) : null}
            </div>
          </SidebarMenuItem>
        ))}
        {events.status === "ready" && upcoming.length === 0 ? (
          <SidebarMenuItem>
            <SidebarMenuButton onClick={() => onOpen("/calendar")}>
              <CalendarIcon />
              <span className="text-sidebar-muted-foreground">Nothing else today</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ) : null}
        <SidebarMenuItem>
          <SidebarMenuButton onClick={() => onOpen("/mail")}>
            <InboxIcon />
            <span className="min-w-0 flex-1 truncate">Inbox</span>
            <Count
              value={
                unread.status === "ready" && unread.data.connected
                  ? unreadBadge(unread.data.data)
                  : null
              }
            />
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}
