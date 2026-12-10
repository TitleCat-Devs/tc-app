import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { useNavigate } from "@tanstack/react-router";
import {
  BellIcon,
  BellOffIcon,
  ChevronDownIcon,
  EyeIcon,
  EyeOffIcon,
  HashIcon,
  InboxIcon,
  InfoIcon,
  LockIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SendIcon,
} from "lucide-react";
import type { KeybindingCommand } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useState, type MouseEvent, type ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Separator } from "~/components/ui/separator";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "~/components/ui/sidebar";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { registerPageCommands, usePageShortcutLabel } from "../pageShortcuts";
import { useConnections } from "../connections/connections";
import type { SlackConversation, SlackUser } from "./slackApi";
import { conversationName, conversationTitle, userDisplayName, userLabel } from "./slackLogic";
import { usePausedUntil, usePresence } from "./slackPresence";
import { useSlackRoute, type SlackView } from "./slackRoute";
import {
  activeStatus,
  appConversationIds,
  buildSidebarSections,
  canFile,
  groupDmSize,
  sectionOf,
  statusUntilLabel,
  type SidebarSectionView,
} from "./slackSidebar";
import {
  updateSlackSidebar,
  useIsVip,
  useSlackSidebar,
  type SidebarSync,
} from "./slackSidebarStore";
import {
  useMentionedConversations,
  useSlackState,
  useUnreadConversations,
  useUnreadMentionCount,
  type SlackDirectory,
} from "./slackStore";
import { SlackAvatar } from "./SlackAvatar";
import { SlackEmoji } from "./SlackEmoji";
import { SlackSearchBox } from "./SlackSearchBox";
import { SidebarDialogs } from "./SlackSidebarDialogs";
import {
  ConversationMenu,
  SectionMenu,
  sectionIcon,
  type MenuAnchor,
  type MenuTarget,
  type SidebarActions,
  type SidebarDialog,
} from "./SlackSidebarMenus";
import { useSummarizeConversation } from "./useSummarizeConversation";

const DM_LIMIT = 12;
const UNREADS_ONLY_KEY = "panther:slack:unreads-only";

/** Commands that walk the sidebar in its visible order; the unread ones skip read rows. */
const SIDEBAR_WALKS: Partial<
  Record<KeybindingCommand, { readonly step: 1 | -1; readonly unreadOnly: boolean }>
> = {
  "panther.slack.nextConversation": { step: 1, unreadOnly: false },
  "panther.slack.previousConversation": { step: -1, unreadOnly: false },
  "panther.slack.nextUnread": { step: 1, unreadOnly: true },
  "panther.slack.previousUnread": { step: -1, unreadOnly: true },
};

function readUnreadsOnly() {
  try {
    return localStorage.getItem(UNREADS_ONLY_KEY) === "1";
  } catch {
    return false;
  }
}

function writeUnreadsOnly(on: boolean) {
  try {
    localStorage.setItem(UNREADS_ONLY_KEY, on ? "1" : "0");
  } catch {
    // The filter is a per-device convenience.
  }
}

/** Slack's navigation inside the app sidebar, shown in place of the thread list on /slack. */
export function SlackSectionNav() {
  const directory = useSlackState((state) => state.directory);
  if (
    directory.status === "loading" ||
    (directory.status === "ready" && directory.directory.users.size === 0)
  ) {
    return <NavSkeleton />;
  }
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

type DragData =
  | { readonly kind: "conversation"; readonly conversation: SlackConversation }
  | { readonly kind: "section"; readonly section: string };

const SYNC_NOTE: Readonly<Record<SidebarSync, string>> = {
  synced:
    "Sections, stars, notification settings, VIPs and drafts follow you to your other devices.",
  syncing: "Syncing your sidebar layout with TitleCat.",
  error: "Couldn't save your sidebar layout to TitleCat. Panther will retry.",
};

function SlackNav({ directory }: { readonly directory: SlackDirectory }) {
  const route = useSlackRoute(directory);
  const navigate = useNavigate();
  const summarizeConversation = useSummarizeConversation();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const unread = useUnreadConversations();
  const mentioned = useMentionedConversations();
  const mentionCount = useUnreadMentionCount();
  const prefs = useSlackSidebar((state) => state.prefs);
  const sync = useSlackSidebar((state) => state.sync);
  const refusedScopes = useSlackState((state) => state.refusedScopes);
  const connections = useConnections();
  const [unreadsOnly, setUnreadsOnly] = useState(readUnreadsOnly);
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<
    (MenuTarget & { readonly kind: "conversation" | "section"; readonly id: string }) | null
  >(null);
  const [dialog, setDialog] = useState<SidebarDialog | null>(null);
  const [dragging, setDragging] = useState<DragData | null>(null);
  const [now] = useState(Date.now);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

  const missingScopes = new Set([
    ...(connections.status === "ready" ? (connections.data.slack.missingScopes ?? []) : []),
    ...refusedScopes,
  ]);
  const me = directory.identity.user_id;
  const name = (conversation: SlackConversation) =>
    conversationName(conversation, directory.users, me);
  const apps = appConversationIds(directory.conversations, directory.users);
  const currentKey = viewKey(route.view);
  const sections = buildSidebarSections({
    conversations: directory.conversations,
    prefs,
    name,
    latest: directory.latest,
    empty: directory.empty,
    unread,
    mentioned,
    apps,
    currentId: route.view?.kind === "conversation" ? route.view.channel : null,
    unreadsOnly,
    showAll,
    dmLimit: DM_LIMIT,
    now,
  });
  const hiddenIds = new Set(prefs.hidden);
  const hiddenConversations = directory.conversations
    .filter((conversation) => hiddenIds.has(conversation.id))
    .toSorted((a, b) => name(a).localeCompare(name(b)));

  const select = (view: SlackView) => {
    route.select(view);
    if (isMobile) setOpenMobile(false);
  };
  const toggleUnreadsOnly = (on: boolean) => {
    setUnreadsOnly(on);
    writeUnreadsOnly(on);
  };

  const actions: SidebarActions = {
    directory,
    prefs,
    sections,
    apps,
    missingScopes,
    name,
    openDialog: setDialog,
    open: (id) => select({ kind: "conversation", channel: id, focusTs: null }),
    search: (text) => select({ kind: "search", query: text }),
    openPanel: (id, panel) => {
      void navigate({ to: "/slack", search: { c: id, panel } });
      if (isMobile) setOpenMobile(false);
    },
    summarize: (conversation, range) => void summarizeConversation(directory, conversation, range),
  };

  const previousShortcut = usePageShortcutLabel("slack", "panther.slack.previousConversation");
  const nextShortcut = usePageShortcutLabel("slack", "panther.slack.nextConversation");
  const onCommand = useEffectEvent((command: KeybindingCommand) => {
    const walk = SIDEBAR_WALKS[command];
    if (walk === undefined) return false;
    const { step, unreadOnly } = walk;
    const rows: ReadonlyArray<{
      readonly key: string;
      readonly view: SlackView;
      readonly unread: boolean;
    }> = [
      { key: "@unreads", view: { kind: "unreads" }, unread: false },
      { key: "@activity", view: { kind: "activity" }, unread: mentionCount > 0 },
      { key: "@threads", view: { kind: "threads" }, unread: false },
      { key: "@drafts", view: { kind: "drafts" }, unread: false },
      ...sections
        .flatMap((section) => section.rows)
        .map((conversation) => ({
          key: conversation.id,
          view: { kind: "conversation", channel: conversation.id, focusTs: null } as const,
          unread: unread.has(conversation.id),
        })),
    ];
    const candidates = unreadOnly
      ? rows.filter((row) => row.unread || row.key === currentKey)
      : rows;
    const index = candidates.findIndex((row) => row.key === currentKey);
    const next =
      index < 0 ? candidates[step > 0 ? 0 : candidates.length - 1] : candidates[index + step];
    if (next !== undefined && next.key !== currentKey) select(next.view);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers Slack's conversation switching with the shortcut dispatcher
  useEffect(() => registerPageCommands("slack", (command) => onCommand(command)), []);

  const onDragStart = (event: DragStartEvent) => {
    setDragging((event.active.data.current as DragData | undefined) ?? null);
  };
  const onDragEnd = (event: DragEndEvent) => {
    setDragging(null);
    const data = event.active.data.current as DragData | undefined;
    const target = event.over?.data.current?.section as string | undefined;
    if (data === undefined || target === undefined) return;
    if (data.kind === "conversation") {
      if (sectionOf(prefs, data.conversation, apps) === target) return;
      if (!canFile(data.conversation, target, apps)) return;
      updateSlackSidebar({
        type: "moveConversation",
        conversation: data.conversation.id,
        section: target,
      });
      return;
    }
    if (data.section === target) return;
    const ids = prefs.sections.map((section) => section.id);
    const from = ids.indexOf(data.section);
    const to = ids.indexOf(target);
    // Dropped on a section above lands before it; below, after it.
    updateSlackSidebar({
      type: "moveSection",
      id: data.section,
      before: from > to ? target : (ids[to + 1] ?? null),
    });
  };

  const openConversationMenu = (id: string, anchor: MenuAnchor, returnFocus: HTMLElement) =>
    setMenu({ kind: "conversation", id, anchor, returnFocus });
  const openSectionMenu = (id: string, anchor: MenuAnchor, returnFocus: HTMLElement) =>
    setMenu({ kind: "section", id, anchor, returnFocus });

  const visibleSections = sections.filter((section) =>
    unreadsOnly
      ? section.rows.length > 0
      : section.id === "channels" ||
        section.id === "dms" ||
        section.custom ||
        section.total > 0 ||
        (dragging?.kind === "conversation" && canFile(dragging.conversation, section.id, apps)),
  );
  const menuConversation =
    menu?.kind === "conversation" ? directory.conversationsById.get(menu.id) : undefined;
  const menuSectionIndex =
    menu?.kind === "section" ? sections.findIndex((section) => section.id === menu.id) : -1;
  const menuSection = sections[menuSectionIndex];

  return (
    <SidebarGroup aria-label="Slack">
      <SlackSearchBox
        directory={directory}
        routeQuery={route.view?.kind === "search" ? route.view.query : null}
        onSearch={(text) => select({ kind: "search", query: text })}
        onOpen={(id) => select({ kind: "conversation", channel: id, focusTs: null })}
        onClear={() => {
          // Bare /slack reopens the last conversation or list, as Slack's clear does.
          if (route.view?.kind === "search") void navigate({ to: "/slack", search: {} });
        }}
      />

      <label className="mb-1 flex h-7 cursor-pointer items-center gap-2 px-(--sidebar-row-content-inset) text-sidebar-muted-foreground text-xs hover:text-sidebar-foreground">
        <span className="min-w-0 flex-1 truncate">Unreads only</span>
        <Switch size="sm" checked={unreadsOnly} onCheckedChange={toggleUnreadsOnly} />
      </label>

      <SidebarMenu>
        <NavRow
          active={currentKey === "@unreads"}
          unread={unread.size > 0}
          icon={<InboxIcon />}
          label="All unreads"
          onClick={() => select({ kind: "unreads" })}
        />
        <NavRow
          active={currentKey === "@activity"}
          unread={mentionCount > 0}
          badge={mentionCount}
          icon={<BellIcon />}
          label="Activity"
          onClick={() => select({ kind: "activity" })}
        />
        <NavRow
          active={currentKey === "@threads"}
          unread={false}
          icon={<MessagesSquareIcon />}
          label="Threads"
          onClick={() => select({ kind: "threads" })}
        />
        <NavRow
          active={currentKey === "@drafts"}
          unread={false}
          icon={<SendIcon />}
          label="Drafts & sent"
          onClick={() => select({ kind: "drafts" })}
        />
      </SidebarMenu>
      <Separator className="mt-2" />

      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDragging(null)}
      >
        {visibleSections.map((section) => (
          <SectionBlock
            key={section.id}
            section={section}
            dragging={dragging}
            apps={apps}
            unreadsOnly={unreadsOnly}
            menuOpen={menu?.kind === "section" && menu.id === section.id}
            onOpenMenu={openSectionMenu}
          >
            {section.rows.map((conversation) => (
              <ConversationRow
                key={conversation.id}
                conversation={conversation}
                directory={directory}
                label={name(conversation)}
                isApp={apps.has(conversation.id)}
                now={now}
                active={conversation.id === currentKey}
                unread={conversation.id !== currentKey && unread.has(conversation.id)}
                muted={prefs.muted.includes(conversation.id)}
                menuOpen={menu?.kind === "conversation" && menu.id === conversation.id}
                onSelect={() =>
                  select({ kind: "conversation", channel: conversation.id, focusTs: null })
                }
                onOpenMenu={openConversationMenu}
              />
            ))}
            {section.limitable &&
            (section.overflow > 0 ||
              (showAll.has(section.id) && !section.collapsed && !unreadsOnly)) ? (
              <SidebarMenuItem>
                <SidebarMenuButton
                  size="sm"
                  onClick={() => {
                    const next = new Set(showAll);
                    if (!next.delete(section.id)) next.add(section.id);
                    setShowAll(next);
                  }}
                >
                  <ChevronDownIcon className={showAll.has(section.id) ? "rotate-180" : undefined} />
                  <span>
                    {showAll.has(section.id) ? "Show fewer" : `Show all ${section.total}`}
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ) : null}
          </SectionBlock>
        ))}
        <DragOverlay dropAnimation={null}>
          {dragging?.kind === "conversation" ? (
            <div className="flex h-8 items-center gap-2 rounded-md bg-sidebar-row-selected px-(--sidebar-row-content-inset) font-medium text-sidebar-foreground text-sm shadow-md">
              <RowIcon
                conversation={dragging.conversation}
                directory={directory}
                isApp={apps.has(dragging.conversation.id)}
              />
              <span className="truncate">{name(dragging.conversation)}</span>
            </div>
          ) : dragging?.kind === "section" ? (
            <div className="flex h-8 items-center rounded-md bg-sidebar-row-selected px-(--sidebar-row-content-inset) font-medium text-sidebar-foreground text-sm shadow-md">
              {sections.find((section) => section.id === dragging.section)?.label}
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {unreadsOnly && visibleSections.length === 0 ? (
        <p className="mt-3 px-(--sidebar-row-content-inset) text-sidebar-muted-foreground text-xs">
          You're all caught up.
        </p>
      ) : null}

      <SidebarMenu className="mt-3">
        <SidebarMenuItem>
          <SidebarMenuButton
            size="sm"
            onClick={() => setDialog({ kind: "createSection", fileConversation: null })}
          >
            <PlusIcon />
            <span>Add section</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        {hiddenConversations.length > 0 ? (
          <SidebarMenuItem>
            <Menu>
              <MenuTrigger render={<SidebarMenuButton size="sm" />}>
                <EyeOffIcon />
                <span>Show hidden ({hiddenConversations.length})</span>
              </MenuTrigger>
              <MenuPopup align="start" side="top">
                {hiddenConversations.map((conversation) => (
                  <MenuItem
                    key={conversation.id}
                    onClick={() =>
                      updateSlackSidebar({
                        type: "setHidden",
                        conversation: conversation.id,
                        hidden: false,
                      })
                    }
                  >
                    <EyeIcon />
                    {conversationTitle(conversation, directory.users, me)}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          </SidebarMenuItem>
        ) : null}
      </SidebarMenu>

      <div className="mt-3 flex items-center gap-1 px-(--sidebar-row-content-inset) text-sidebar-muted-foreground text-xs">
        <span className="truncate">{directory.identity.team}</span>
        <Tooltip>
          <TooltipTrigger
            render={<Button size="icon-micro" variant="ghost-muted" aria-label="About this list" />}
          >
            <InfoIcon />
          </TooltipTrigger>
          <TooltipPopup side="top">
            Slack doesn't share your sidebar with other apps, so these are Panther's own.{" "}
            {SYNC_NOTE[sync]} Unread markers stay on this device.
            {previousShortcut && nextShortcut
              ? ` ${previousShortcut}/${nextShortcut} switches conversations;`
              : null}{" "}
            Shift+F10 opens a conversation's menu.
          </TooltipPopup>
        </Tooltip>
      </div>

      {menu?.kind === "conversation" && menuConversation !== undefined ? (
        <ConversationMenu
          target={menu}
          conversation={menuConversation}
          actions={actions}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {menu?.kind === "section" && menuSection !== undefined ? (
        <SectionMenu
          target={menu}
          section={menuSection}
          actions={actions}
          previousId={prefs.sections[menuSectionIndex - 1]?.id ?? null}
          afterNextId={prefs.sections[menuSectionIndex + 2]?.id ?? null}
          isLast={menuSectionIndex === prefs.sections.length - 1}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {dialog !== null ? (
        <SidebarDialogs dialog={dialog} actions={actions} onClose={() => setDialog(null)} />
      ) : null}
    </SidebarGroup>
  );
}

const pointAnchor = (event: MouseEvent) => {
  const point = DOMRect.fromRect({ x: event.clientX, y: event.clientY });
  return { getBoundingClientRect: () => point };
};

function SectionBlock({
  section,
  dragging,
  apps,
  unreadsOnly,
  menuOpen,
  onOpenMenu,
  children,
}: {
  readonly section: SidebarSectionView;
  readonly dragging: DragData | null;
  readonly apps: ReadonlySet<string>;
  readonly unreadsOnly: boolean;
  readonly menuOpen: boolean;
  readonly onOpenMenu: (id: string, anchor: MenuAnchor, returnFocus: HTMLElement) => void;
  readonly children: ReactNode;
}) {
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `section:${section.id}`,
    data: { section: section.id },
  });
  const {
    setNodeRef: setDragRef,
    listeners: dragListeners,
    isDragging,
  } = useDraggable({
    id: `move-section:${section.id}`,
    data: { kind: "section", section: section.id } satisfies DragData,
  });
  const accepts =
    dragging?.kind === "conversation"
      ? canFile(dragging.conversation, section.id, apps)
      : dragging?.kind === "section" && dragging.section !== section.id;
  const open = !section.collapsed;

  return (
    <div
      ref={setDropRef}
      className={cn(
        "rounded-md",
        isOver && accepts && "bg-sidebar-row-hover ring-1 ring-ring/50 ring-inset",
      )}
    >
      <div
        ref={setDragRef}
        className={cn("group/section mt-3 flex items-center", isDragging && "opacity-50")}
        onContextMenu={(event) => {
          event.preventDefault();
          onOpenMenu(section.id, pointAnchor(event), event.currentTarget);
        }}
      >
        <button
          type="button"
          aria-expanded={open}
          onClick={() =>
            updateSlackSidebar({ type: "setCollapsed", id: section.id, collapsed: open })
          }
          onKeyDown={(event) => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              onOpenMenu(section.id, event.currentTarget, event.currentTarget);
            }
          }}
          {...dragListeners}
          className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left font-medium text-sidebar-muted-foreground text-sm outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span
            aria-hidden
            className="flex size-4 shrink-0 items-center justify-center text-(--sidebar-icon-color) [&_svg]:size-4"
          >
            <span className={open ? "flex group-hover/section:hidden" : "hidden"}>
              {sectionIcon(section.id)}
            </span>
            <ChevronDownIcon className={open ? "hidden group-hover/section:block" : "-rotate-90"} />
          </span>
          <span className="truncate">{section.label}</span>
        </button>
        <span
          data-open={menuOpen ? "" : undefined}
          className="flex shrink-0 pe-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/section:opacity-100 data-open:opacity-100 pointer-coarse:opacity-100"
        >
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={`${section.label} section options`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(event) => onOpenMenu(section.id, event.currentTarget, event.currentTarget)}
          >
            <MoreHorizontalIcon />
          </Button>
        </span>
      </div>
      <div className="ps-3">
        <SidebarMenu aria-label={section.label}>{children}</SidebarMenu>
      </div>
      {open && !unreadsOnly && section.rows.length === 0 ? (
        <p className="ps-9 pe-(--sidebar-row-content-inset) pb-1 text-sidebar-muted-foreground text-xs">
          {section.total > 0
            ? "Nothing matches this section's filter."
            : section.id === "channels"
              ? "You're not in any channels."
              : section.id === "dms"
                ? "No direct messages yet."
                : section.id === "groups"
                  ? "Drop a group message here."
                  : section.id === "starred"
                    ? "Drop a conversation here to star it."
                    : section.id === "apps"
                      ? "Drop an app conversation here."
                      : "Drag conversations here, or use Move conversation."}
        </p>
      ) : null}
    </div>
  );
}

function SnoozeGlyph() {
  return (
    <svg viewBox="0 0 8 8" aria-hidden="true" className="size-2">
      <path
        d="M2 2h4L2 6h4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PresenceAvatar({
  user,
  userId,
  label,
  bot,
}: {
  readonly user: SlackUser | undefined;
  readonly userId: string | undefined;
  readonly label: string;
  readonly bot: boolean;
}) {
  const presence = usePresence(bot ? undefined : userId);
  const paused = usePausedUntil(bot ? undefined : userId);
  const states = [
    presence === "active" ? "active" : presence === "away" ? "away" : null,
    paused ? "notifications paused" : null,
  ].filter(Boolean);
  return (
    <span className="relative flex shrink-0">
      <SlackAvatar size="sm" name={label} image={user?.profile?.image_48} bot={bot} />
      {presence !== undefined || paused ? (
        <span
          className={cn(
            "absolute flex items-center justify-center rounded-full border-2 border-sidebar text-sidebar",
            // Slack swaps the dot for a larger "z" badge while notifications are paused.
            paused ? "-end-1 -bottom-1 size-3.5" : "-end-0.5 -bottom-0.5 size-2.5",
            presence === "active" ? "bg-success" : "bg-sidebar-muted-foreground",
          )}
        >
          {paused ? <SnoozeGlyph /> : null}
          <span className="sr-only">, {states.join(", ")}</span>
        </span>
      ) : null}
    </span>
  );
}

function RowIcon({
  conversation,
  directory,
  isApp,
}: {
  readonly conversation: SlackConversation;
  readonly directory: SlackDirectory;
  readonly isApp: boolean;
}) {
  if (conversation.is_im) {
    return (
      <PresenceAvatar
        user={directory.users.get(conversation.user ?? "")}
        userId={conversation.user}
        label={userLabel(conversation.user, directory.users)}
        bot={isApp}
      />
    );
  }
  if (conversation.is_mpim) {
    const myHandle = directory.users.get(directory.identity.user_id)?.name;
    return (
      <span className="flex size-5 shrink-0 items-center justify-center">
        <Badge size="sm" variant="secondary">
          {groupDmSize(conversation, myHandle)}
        </Badge>
      </span>
    );
  }
  return (
    <span className="flex size-5 shrink-0 items-center justify-center">
      {conversation.is_private ? <LockIcon className="size-4" /> : <HashIcon className="size-4" />}
    </span>
  );
}

function StatusEmoji({
  user,
  now,
}: {
  readonly user: SlackUser | undefined;
  readonly now: number;
}) {
  const status = activeStatus(user, now);
  if (status === null) return null;
  const emoji = status.emoji || "speech_balloon";
  const until = statusUntilLabel(status.expiration, new Date(now));
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex shrink-0 text-xs" />}>
        <SlackEmoji name={emoji} />
      </TooltipTrigger>
      <TooltipPopup side="top">
        <span className="flex items-center gap-1.5 font-semibold">
          <SlackEmoji name={emoji} />
          {status.text}
        </span>
        {until !== null ? <span className="block text-muted-foreground">{until}</span> : null}
      </TooltipPopup>
    </Tooltip>
  );
}

function ConversationRow({
  conversation,
  directory,
  label,
  isApp,
  now,
  active,
  unread,
  muted,
  menuOpen,
  onSelect,
  onOpenMenu,
}: {
  readonly conversation: SlackConversation;
  readonly directory: SlackDirectory;
  readonly label: string;
  readonly isApp: boolean;
  readonly now: number;
  readonly active: boolean;
  readonly unread: boolean;
  readonly muted: boolean;
  readonly menuOpen: boolean;
  readonly onSelect: () => void;
  readonly onOpenMenu: (id: string, anchor: MenuAnchor, returnFocus: HTMLElement) => void;
}) {
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: conversation.id,
    data: { kind: "conversation", conversation } satisfies DragData,
  });
  const person =
    conversation.is_im && !isApp ? directory.users.get(conversation.user ?? "") : undefined;
  const isSelf = conversation.is_im === true && conversation.user === directory.identity.user_id;
  const vip = useIsVip(person === undefined ? undefined : conversation.user);
  return (
    <SidebarMenuItem ref={setNodeRef}>
      <SidebarMenuButton
        isActive={active}
        aria-current={active ? "page" : undefined}
        onClick={onSelect}
        onContextMenu={(event) => {
          event.preventDefault();
          onOpenMenu(conversation.id, pointAnchor(event), event.currentTarget);
        }}
        onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            onOpenMenu(conversation.id, event.currentTarget, event.currentTarget);
          }
        }}
        {...listeners}
      >
        <span className={cn("flex shrink-0", (muted || isDragging) && "opacity-50")}>
          <RowIcon conversation={conversation} directory={directory} isApp={isApp} />
        </span>
        <span
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1.5",
            unread && "font-semibold text-sidebar-foreground",
            (muted || isDragging) && "opacity-50",
          )}
        >
          <span className="truncate">
            {isSelf ? (userDisplayName(person) ?? directory.identity.user) : label}
          </span>
          {isSelf ? <span className="shrink-0 font-normal opacity-70">you</span> : null}
          {person !== undefined ? <StatusEmoji user={person} now={now} /> : null}
          {vip ? (
            <Badge size="sm" variant="secondary">
              VIP
            </Badge>
          ) : null}
        </span>
        <span
          className={cn(
            "flex size-5 shrink-0 items-center justify-center group-hover/menu-item:invisible group-has-focus-visible/menu-item:invisible",
            menuOpen && "invisible",
          )}
        >
          {muted ? (
            <>
              <BellOffIcon aria-hidden className="size-3 opacity-50" />
              <span className="sr-only">, muted</span>
            </>
          ) : unread ? (
            <span className="size-1.5 rounded-full bg-primary">
              <span className="sr-only">, unread</span>
            </span>
          ) : null}
        </span>
      </SidebarMenuButton>
      <span
        data-open={menuOpen ? "" : undefined}
        className="absolute inset-y-0 end-(--sidebar-row-content-inset) flex items-center opacity-0 transition-opacity group-hover/menu-item:opacity-100 group-has-focus-visible/menu-item:opacity-100 data-open:opacity-100 pointer-coarse:opacity-100"
      >
        <Button
          size="icon-micro"
          variant="ghost-muted"
          aria-label={`${label} options`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => onOpenMenu(conversation.id, event.currentTarget, event.currentTarget)}
        >
          <MoreHorizontalIcon />
        </Button>
      </span>
    </SidebarMenuItem>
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
