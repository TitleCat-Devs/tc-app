import {
  AtSignIcon,
  ChevronDownIcon,
  InfoIcon,
  MessagesSquareIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  SidebarGroup,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "~/components/ui/sidebar";
import { Skeleton } from "~/components/ui/skeleton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import type { SlackConversation } from "./slackApi";
import { conversationName, sidebarGroups } from "./slackLogic";
import { useSlackRoute, type SlackView } from "./slackRoute";
import {
  useSlackState,
  useUnreadConversations,
  useUnreadMentionCount,
  type SlackDirectory,
} from "./slackStore";
import { ConversationIcon } from "./SlackAvatar";

const DM_LIMIT = 12;
const COLLAPSED_KEY = "panther:slack:collapsed-groups";

type Collapsed = { readonly channels: boolean; readonly dms: boolean };

function readCollapsed(): Collapsed {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "{}") as Partial<Collapsed>;
    return { channels: raw.channels === true, dms: raw.dms === true };
  } catch {
    return { channels: false, dms: false };
  }
}

function writeCollapsed(collapsed: Collapsed) {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed));
  } catch {
    // Collapsed groups are a per-device convenience.
  }
}

/** Slack's navigation inside the app sidebar, shown in place of the thread list on /slack. */
export function SlackSectionNav() {
  const directory = useSlackState((state) => state.directory);
  if (directory.status === "loading") return <NavSkeleton />;
  if (directory.status !== "ready") return null;
  return <SlackNav directory={directory.directory} />;
}

function SkeletonRow({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex h-8 items-center gap-2 px-(--sidebar-row-content-inset)">
      <Skeleton className="size-4" />
      {children}
    </div>
  );
}

function NavSkeleton() {
  return (
    <SidebarGroup aria-busy aria-label="Loading Slack">
      <SkeletonRow>
        <Skeleton className="h-3 w-2/3" />
      </SkeletonRow>
      <SkeletonRow>
        <Skeleton className="h-3 w-1/2" />
      </SkeletonRow>
      <div className="h-4" />
      <SkeletonRow>
        <Skeleton className="h-3 w-3/4" />
      </SkeletonRow>
      <SkeletonRow>
        <Skeleton className="h-3 w-7/12" />
      </SkeletonRow>
      <SkeletonRow>
        <Skeleton className="h-3 w-5/6" />
      </SkeletonRow>
      <div className="h-4" />
      <SkeletonRow>
        <Skeleton className="h-3 w-2/3" />
      </SkeletonRow>
      <SkeletonRow>
        <Skeleton className="h-3 w-1/2" />
      </SkeletonRow>
    </SidebarGroup>
  );
}

const viewKey = (view: SlackView | null) =>
  view === null
    ? null
    : view.kind === "conversation"
      ? view.channel
      : view.kind === "search"
        ? null
        : `@${view.kind}`;

function SlackNav({ directory }: { readonly directory: SlackDirectory }) {
  const route = useSlackRoute(directory);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const unread = useUnreadConversations();
  const mentionCount = useUnreadMentionCount();
  const [query, setQuery] = useState(route.view?.kind === "search" ? route.view.query : "");
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [showAllDms, setShowAllDms] = useState(false);
  const me = directory.identity.user_id;
  const name = (conversation: SlackConversation) =>
    conversationName(conversation, directory.users, me);
  const currentKey = viewKey(route.view);
  const groups = sidebarGroups({
    conversations: directory.conversations,
    name,
    latest: directory.latest,
    unread,
    currentId: route.view?.kind === "conversation" ? route.view.channel : null,
    collapsed,
    showAllDms,
    dmLimit: DM_LIMIT,
  });

  const select = (view: SlackView) => {
    route.select(view);
    if (isMobile) setOpenMobile(false);
  };
  const toggle = (group: keyof Collapsed) => {
    const next = { ...collapsed, [group]: !collapsed[group] };
    setCollapsed(next);
    writeCollapsed(next);
  };

  // Alt+Up/Down walks the sidebar in its visible order; with Shift, only unread rows.
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const rows: ReadonlyArray<{
      readonly key: string;
      readonly view: SlackView;
      readonly unread: boolean;
    }> = [
      { key: "@mentions", view: { kind: "mentions" }, unread: mentionCount > 0 },
      { key: "@threads", view: { kind: "threads" }, unread: false },
      ...[...groups.channels, ...groups.dms].map((conversation) => ({
        key: conversation.id,
        view: { kind: "conversation", channel: conversation.id, focusTs: null } as const,
        unread: unread.has(conversation.id),
      })),
    ];
    const candidates = event.shiftKey
      ? rows.filter((row) => row.unread || row.key === currentKey)
      : rows;
    const index = candidates.findIndex((row) => row.key === currentKey);
    const step = event.key === "ArrowDown" ? 1 : -1;
    const next =
      index < 0 ? candidates[step > 0 ? 0 : candidates.length - 1] : candidates[index + step];
    event.preventDefault();
    if (next !== undefined && next.key !== currentKey) select(next.view);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for Slack's Alt+Up/Down conversation switching on the window
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const conversationRow = (conversation: SlackConversation) => {
    const current = conversation.id === currentKey;
    return (
      <NavRow
        key={conversation.id}
        active={current}
        unread={!current && unread.has(conversation.id)}
        icon={<ConversationIcon conversation={conversation} users={directory.users} />}
        label={name(conversation)}
        onClick={() => select({ kind: "conversation", channel: conversation.id, focusTs: null })}
      />
    );
  };

  return (
    <SidebarGroup aria-label="Slack">
      <form
        role="search"
        className="mb-1"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = query.trim();
          if (trimmed !== "") select({ kind: "search", query: trimmed });
        }}
      >
        <div className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 py-1.5 font-medium text-sidebar-muted-foreground text-sm focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-ring/70 focus-within:ring-inset hover:bg-sidebar-row-hover hover:text-sidebar-foreground">
          <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
          <SidebarInput
            nativeInput
            type="search"
            aria-label="Search Slack"
            placeholder={`Search ${directory.identity.team}`}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query !== "") {
                event.preventDefault();
                setQuery("");
              }
            }}
          />
          {query !== "" ? (
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              className="shrink-0"
              aria-label="Clear search"
              onClick={() => setQuery("")}
            >
              <XIcon className="size-3" />
            </Button>
          ) : null}
        </div>
      </form>

      <SidebarMenu>
        <NavRow
          active={currentKey === "@mentions"}
          unread={mentionCount > 0}
          badge={mentionCount}
          icon={<AtSignIcon />}
          label="Mentions"
          onClick={() => select({ kind: "mentions" })}
        />
        <NavRow
          active={currentKey === "@threads"}
          unread={false}
          icon={<MessagesSquareIcon />}
          label="Threads"
          onClick={() => select({ kind: "threads" })}
        />
      </SidebarMenu>

      <GroupToggle
        label="Channels"
        open={!collapsed.channels}
        onToggle={() => toggle("channels")}
      />
      <SidebarMenu aria-label="Channels">{groups.channels.map(conversationRow)}</SidebarMenu>
      {!collapsed.channels && groups.channels.length === 0 ? (
        <p className="px-(--sidebar-row-content-inset) text-sidebar-muted-foreground text-xs">
          You're not in any channels.
        </p>
      ) : null}

      <GroupToggle label="Direct messages" open={!collapsed.dms} onToggle={() => toggle("dms")} />
      <SidebarMenu aria-label="Direct messages">
        {groups.dms.map(conversationRow)}
        {groups.hiddenDms > 0 || (showAllDms && !collapsed.dms && groups.totalDms > DM_LIMIT) ? (
          <SidebarMenuItem>
            <SidebarMenuButton size="sm" onClick={() => setShowAllDms(!showAllDms)}>
              <ChevronDownIcon className={showAllDms ? "rotate-180" : undefined} />
              <span>{showAllDms ? "Show fewer" : `Show all ${groups.totalDms}`}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ) : null}
      </SidebarMenu>

      <div className="mt-3 flex items-center gap-1 px-(--sidebar-row-content-inset) text-sidebar-muted-foreground text-xs">
        <span className="truncate">{directory.identity.team}</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button size="icon-micro" variant="ghost-muted" aria-label="About unread markers" />
            }
          >
            <InfoIcon />
          </TooltipTrigger>
          <TooltipPopup side="top">
            Unread markers are kept on this device. Reading here doesn't mark messages read in
            Slack. Alt+Up/Down switches conversations.
          </TooltipPopup>
        </Tooltip>
      </div>
    </SidebarGroup>
  );
}

function GroupToggle({
  label,
  open,
  onToggle,
}: {
  readonly label: string;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="mt-3 mb-0.5 flex h-6 w-full cursor-pointer items-center gap-1 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left font-medium text-sidebar-muted-foreground text-xs outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="truncate">{label}</span>
      <ChevronDownIcon
        aria-hidden
        className={cn("size-3 shrink-0 transition-transform", !open && "-rotate-90")}
      />
    </button>
  );
}

function NavRow({
  active,
  unread,
  badge = 0,
  icon,
  label,
  onClick,
}: {
  readonly active: boolean;
  readonly unread: boolean;
  readonly badge?: number;
  readonly icon: ReactNode;
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={active}
        aria-current={active ? "page" : undefined}
        onClick={onClick}
      >
        {icon}
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            unread && "font-semibold text-sidebar-foreground",
          )}
        >
          {label}
        </span>
        {badge > 0 ? (
          <span className="grid h-4.5 min-w-4.5 shrink-0 place-items-center rounded-full bg-primary px-1 font-semibold text-3xs text-primary-foreground tabular-nums">
            {badge}
          </span>
        ) : unread ? (
          <span className="size-1.5 shrink-0 rounded-full bg-primary">
            <span className="sr-only">, unread</span>
          </span>
        ) : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
