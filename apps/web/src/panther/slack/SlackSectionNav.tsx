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
import {
  AtSignIcon,
  BellIcon,
  BellOffIcon,
  CheckIcon,
  ChevronDownIcon,
  EyeIcon,
  EyeOffIcon,
  FolderInputIcon,
  InboxIcon,
  InfoIcon,
  LinkIcon,
  LogOutIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  StarIcon,
  StarOffIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import {
  SidebarGroup,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "~/components/ui/sidebar";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { requestConfirmDialog } from "~/confirmDialog";
import { cn, randomUUID } from "~/lib/utils";

import { fetchConnections } from "../titlecat/workspaceApi";
import { reloadSharedTitlecatQueries, useSharedTitlecatQuery } from "../useTitlecatQuery";
import { isMissingScopeError, writeScope, type SlackConversation } from "./slackApi";
import { conversationName } from "./slackLogic";
import { useSlackRoute, type SlackView } from "./slackRoute";
import {
  MAX_SECTION_NAME,
  buildSidebarSections,
  canFile,
  homeSection,
  isDm,
  sectionOf,
  type SectionSort,
  type SidebarSectionView,
  type SlackSidebarPrefs,
} from "./slackSidebar";
import { updateSlackSidebar, useSlackSidebar, type SidebarSync } from "./slackSidebarStore";
import {
  SLACK_CONNECTIONS,
  clearRefusedScopes,
  joinSlackConversation,
  leaveSlackConversation,
  markReadEverywhere,
  useSlackState,
  useUnreadConversations,
  useUnreadMentionCount,
  type SlackDirectory,
} from "./slackStore";
import { ConversationIcon } from "./SlackAvatar";

const DM_LIMIT = 12;
const UNREADS_ONLY_KEY = "panther:slack:unreads-only";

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

type DragData =
  | { readonly kind: "conversation"; readonly conversation: SlackConversation }
  | { readonly kind: "section"; readonly section: string };

type MenuAnchor = Element | { readonly getBoundingClientRect: () => DOMRect };

interface MenuTarget {
  readonly conversationId: string;
  readonly anchor: MenuAnchor;
  readonly returnFocus: HTMLElement | null;
}

type NameDialog =
  | { readonly mode: "create"; readonly fileConversation: string | null }
  | { readonly mode: "rename"; readonly id: string; readonly name: string };

const newSectionId = () => `s_${randomUUID().slice(0, 8)}`;

/** Opens Slack's OAuth again so new scopes are granted; the link is fetched fresh since it expires. */
async function reconnectSlack() {
  const connections = await fetchConnections().catch(() => null);
  const url = connections?.slack.connectUrl;
  if (url !== undefined) window.open(url, "_blank", "noopener");
  toastManager.add({
    type: "info",
    title: url === undefined ? "Reconnect Slack in TitleCat Admin" : "Finish reconnecting Slack",
    description:
      url === undefined
        ? "Disconnect Slack and connect it again there to grant Panther the new permissions."
        : "Approve the new permissions in the tab that opened, then come back here.",
    actionProps: {
      children: "I've reconnected",
      onClick: () => {
        clearRefusedScopes();
        reloadSharedTitlecatQueries(SLACK_CONNECTIONS);
      },
    },
  });
}

function reportFailure(title: string, error: unknown) {
  const missingScope = isMissingScopeError(error);
  toastManager.add({
    type: "error",
    title,
    description: missingScope
      ? "Your Slack connection needs new permissions. Reconnect Slack to enable this."
      : error instanceof Error
        ? error.message
        : String(error),
    ...(missingScope
      ? { actionProps: { children: "Reconnect Slack", onClick: () => void reconnectSlack() } }
      : {}),
  });
}

const SYNC_NOTE: Readonly<Record<SidebarSync, string>> = {
  synced: "Sections, stars, mutes and hidden conversations follow you to your other devices.",
  syncing: "Saving your sidebar layout to TitleCat.",
  local: "Your sidebar layout is saved on this device and will sync once TitleCat supports it.",
  error: "Couldn't save your sidebar layout to TitleCat. Panther will retry.",
};

function SlackNav({ directory }: { readonly directory: SlackDirectory }) {
  const route = useSlackRoute(directory);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const unread = useUnreadConversations();
  const mentionCount = useUnreadMentionCount();
  const prefs = useSlackSidebar((state) => state.prefs);
  const sync = useSlackSidebar((state) => state.sync);
  const refusedScopes = useSlackState((state) => state.refusedScopes);
  const connections = useSharedTitlecatQuery(SLACK_CONNECTIONS, fetchConnections);
  const [query, setQuery] = useState(route.view?.kind === "search" ? route.view.query : "");
  const [unreadsOnly, setUnreadsOnly] = useState(readUnreadsOnly);
  const [showAllDms, setShowAllDms] = useState(false);
  const [menuTarget, setMenuTarget] = useState<MenuTarget | null>(null);
  const [nameDialog, setNameDialog] = useState<NameDialog | null>(null);
  const [dragging, setDragging] = useState<DragData | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

  const missingScopes = new Set([
    ...(connections.status === "ready" ? (connections.data.slack.missingScopes ?? []) : []),
    ...refusedScopes,
  ]);
  const me = directory.identity.user_id;
  const name = (conversation: SlackConversation) =>
    conversationName(conversation, directory.users, me);
  const currentKey = viewKey(route.view);
  const sections = buildSidebarSections({
    conversations: directory.conversations,
    prefs,
    name,
    latest: directory.latest,
    unread,
    currentId: route.view?.kind === "conversation" ? route.view.channel : null,
    unreadsOnly,
    showAllDms,
    dmLimit: DM_LIMIT,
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

  // Alt+Up/Down walks the sidebar in its visible order; with Shift, only unread rows.
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const rows: ReadonlyArray<{
      readonly key: string;
      readonly view: SlackView;
      readonly unread: boolean;
    }> = [
      { key: "@unreads", view: { kind: "unreads" }, unread: false },
      { key: "@mentions", view: { kind: "mentions" }, unread: mentionCount > 0 },
      { key: "@threads", view: { kind: "threads" }, unread: false },
      ...sections
        .flatMap((section) => section.rows)
        .map((conversation) => ({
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

  const onDragStart = (event: DragStartEvent) => {
    setDragging((event.active.data.current as DragData | undefined) ?? null);
  };
  const onDragEnd = (event: DragEndEvent) => {
    setDragging(null);
    const data = event.active.data.current as DragData | undefined;
    const target = event.over?.data.current?.section as string | undefined;
    if (data === undefined || target === undefined) return;
    if (data.kind === "conversation") {
      if (sectionOf(prefs, data.conversation) === target) return;
      if (!canFile(data.conversation, target)) return;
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

  const openMenu = (conversationId: string, anchor: MenuAnchor, returnFocus: HTMLElement) =>
    setMenuTarget({ conversationId, anchor, returnFocus });

  const visibleSections = sections.filter((section) =>
    unreadsOnly
      ? section.rows.length > 0
      : section.id !== "starred" || section.total > 0 || dragging?.kind === "conversation",
  );
  const menuConversation =
    menuTarget === null ? undefined : directory.conversationsById.get(menuTarget.conversationId);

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

      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDragging(null)}
      >
        {visibleSections.map((section) => {
          const index = prefs.sections.findIndex((item) => item.id === section.id);
          return (
            <SectionBlock
              key={section.id}
              section={section}
              dragging={dragging}
              previousId={prefs.sections[index - 1]?.id ?? null}
              afterNextId={prefs.sections[index + 2]?.id ?? null}
              isLast={index === prefs.sections.length - 1}
              unreadsOnly={unreadsOnly}
              onRename={() =>
                setNameDialog({ mode: "rename", id: section.id, name: section.label })
              }
            >
              {section.rows.map((conversation) => (
                <ConversationRow
                  key={conversation.id}
                  conversation={conversation}
                  directory={directory}
                  label={name(conversation)}
                  active={conversation.id === currentKey}
                  unread={conversation.id !== currentKey && unread.has(conversation.id)}
                  muted={prefs.muted.includes(conversation.id)}
                  menuOpen={menuTarget?.conversationId === conversation.id}
                  onSelect={() =>
                    select({ kind: "conversation", channel: conversation.id, focusTs: null })
                  }
                  onOpenMenu={openMenu}
                />
              ))}
              {section.id === "dms" &&
              (section.overflow > 0 || (showAllDms && !section.collapsed && !unreadsOnly)) &&
              section.sort === "recent" &&
              section.total > DM_LIMIT ? (
                <SidebarMenuItem>
                  <SidebarMenuButton size="sm" onClick={() => setShowAllDms(!showAllDms)}>
                    <ChevronDownIcon className={showAllDms ? "rotate-180" : undefined} />
                    <span>{showAllDms ? "Show fewer" : `Show all ${section.total}`}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ) : null}
            </SectionBlock>
          );
        })}
        <DragOverlay dropAnimation={null}>
          {dragging?.kind === "conversation" ? (
            <div className="flex h-8 items-center gap-2 rounded-md bg-sidebar-row-selected px-(--sidebar-row-content-inset) font-medium text-sidebar-foreground text-sm shadow-md">
              <ConversationIcon conversation={dragging.conversation} users={directory.users} />
              <span className="truncate">{name(dragging.conversation)}</span>
            </div>
          ) : dragging?.kind === "section" ? (
            <div className="flex h-6 items-center rounded-md bg-sidebar-row-selected px-(--sidebar-row-content-inset) font-medium text-sidebar-foreground text-xs shadow-md">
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
            onClick={() => setNameDialog({ mode: "create", fileConversation: null })}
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
                    {isDm(conversation) ? name(conversation) : `#${name(conversation)}`}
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
            {SYNC_NOTE[sync]} Unread markers stay on this device. Alt+Up/Down switches
            conversations; Shift+F10 opens a conversation's menu.
          </TooltipPopup>
        </Tooltip>
      </div>

      {menuTarget !== null && menuConversation !== undefined ? (
        <ConversationMenu
          target={menuTarget}
          conversation={menuConversation}
          directory={directory}
          label={name(menuConversation)}
          prefs={prefs}
          sections={sections}
          missingScopes={missingScopes}
          onClose={() => setMenuTarget(null)}
          onNewSection={() =>
            setNameDialog({ mode: "create", fileConversation: menuConversation.id })
          }
        />
      ) : null}
      {nameDialog !== null ? (
        <SectionNameDialog dialog={nameDialog} onClose={() => setNameDialog(null)} />
      ) : null}
    </SidebarGroup>
  );
}

function SectionBlock({
  section,
  dragging,
  previousId,
  afterNextId,
  isLast,
  unreadsOnly,
  onRename,
  children,
}: {
  readonly section: SidebarSectionView;
  readonly dragging: DragData | null;
  readonly previousId: string | null;
  /** The section after the next one, which "Move down" places this one before. */
  readonly afterNextId: string | null;
  readonly isLast: boolean;
  readonly unreadsOnly: boolean;
  readonly onRename: () => void;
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
      ? canFile(dragging.conversation, section.id)
      : dragging?.kind === "section" && dragging.section !== section.id;
  const [menuOpen, setMenuOpen] = useState(false);
  const open = !section.collapsed;

  const deleteSection = async () => {
    const confirmed = await requestConfirmDialog(
      `Delete the "${section.label}" section? Its conversations go back to Channels and Direct messages.`,
      { variant: "destructive" },
    );
    if (confirmed === true) updateSlackSidebar({ type: "deleteSection", id: section.id });
  };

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
        className={cn("group/section mt-3 mb-0.5 flex items-center", isDragging && "opacity-50")}
      >
        <button
          type="button"
          aria-expanded={open}
          onClick={() =>
            updateSlackSidebar({ type: "setCollapsed", id: section.id, collapsed: open })
          }
          {...dragListeners}
          className="flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left font-medium text-sidebar-muted-foreground text-xs outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span className="truncate">{section.label}</span>
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", !open && "-rotate-90")}
          />
        </button>
        <span
          data-open={menuOpen ? "" : undefined}
          className="flex shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover/section:opacity-100 data-open:opacity-100 pointer-coarse:opacity-100"
        >
          <Menu open={menuOpen} onOpenChange={setMenuOpen}>
            <MenuTrigger
              render={
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={`${section.label} section options`}
                />
              }
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {section.custom ? <MenuItem onClick={onRename}>Rename…</MenuItem> : null}
              <MenuSub>
                <MenuSubTrigger>Sort</MenuSubTrigger>
                <MenuSubPopup>
                  <MenuRadioGroup
                    value={section.sort}
                    onValueChange={(value: SectionSort) =>
                      updateSlackSidebar({ type: "setSort", id: section.id, sort: value })
                    }
                  >
                    <SortOption value="alpha" label="Alphabetically" />
                    <SortOption value="recent" label="By recent activity" />
                  </MenuRadioGroup>
                </MenuSubPopup>
              </MenuSub>
              <MenuItem
                disabled={previousId === null}
                onClick={() =>
                  previousId !== null &&
                  updateSlackSidebar({ type: "moveSection", id: section.id, before: previousId })
                }
              >
                Move up
              </MenuItem>
              <MenuItem
                disabled={isLast}
                onClick={() =>
                  updateSlackSidebar({ type: "moveSection", id: section.id, before: afterNextId })
                }
              >
                Move down
              </MenuItem>
              {section.custom ? (
                <>
                  <MenuSeparator />
                  <MenuItem variant="destructive" onClick={() => void deleteSection()}>
                    Delete section…
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        </span>
      </div>
      <SidebarMenu aria-label={section.label}>{children}</SidebarMenu>
      {open && !unreadsOnly && section.total === 0 ? (
        <p className="px-(--sidebar-row-content-inset) pb-1 text-sidebar-muted-foreground text-xs">
          {section.id === "channels"
            ? "You're not in any channels."
            : section.id === "dms"
              ? "No direct messages yet."
              : section.id === "starred"
                ? "Drop a conversation here to star it."
                : "Drag conversations here, or use Move to section."}
        </p>
      ) : null}
    </div>
  );
}

function SortOption({ value, label }: { readonly value: SectionSort; readonly label: string }) {
  return (
    <MenuRadioItem value={value} closeOnClick>
      <span className="flex items-center justify-between gap-3">
        {label}
        <MenuRadioItemIndicator />
      </span>
    </MenuRadioItem>
  );
}

function ConversationRow({
  conversation,
  directory,
  label,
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
  return (
    <SidebarMenuItem ref={setNodeRef}>
      <SidebarMenuButton
        isActive={active}
        aria-current={active ? "page" : undefined}
        onClick={onSelect}
        onContextMenu={(event) => {
          event.preventDefault();
          const point = DOMRect.fromRect({ x: event.clientX, y: event.clientY });
          onOpenMenu(conversation.id, { getBoundingClientRect: () => point }, event.currentTarget);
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
          <ConversationIcon conversation={conversation} users={directory.users} />
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            unread && "font-semibold text-sidebar-foreground",
            (muted || isDragging) && "opacity-50",
          )}
        >
          {label}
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

function ConversationMenu({
  target,
  conversation,
  directory,
  label,
  prefs,
  sections,
  missingScopes,
  onClose,
  onNewSection,
}: {
  readonly target: MenuTarget;
  readonly conversation: SlackConversation;
  readonly directory: SlackDirectory;
  readonly label: string;
  readonly prefs: SlackSidebarPrefs;
  readonly sections: ReadonlyArray<SidebarSectionView>;
  readonly missingScopes: ReadonlySet<string>;
  readonly onClose: () => void;
  readonly onNewSection: () => void;
}) {
  const id = conversation.id;
  const starred = prefs.starred.includes(id);
  const muted = prefs.muted.includes(id);
  const hidden = prefs.hidden.includes(id);
  const current = sectionOf(prefs, conversation);
  const isChannel = !isDm(conversation);
  const title = isChannel ? `#${label}` : label;
  const canWrite = !missingScopes.has(writeScope(conversation));
  const destinations = sections.filter(
    (section) => section.id !== current && canFile(conversation, section.id),
  );

  const markRead = () =>
    void markReadEverywhere(id, canWrite).catch((error: unknown) =>
      reportFailure("Marked read in Panther, but Slack didn't update", error),
    );
  const copyLink = () => {
    const base = directory.identity.url.replace(/\/?$/, "/");
    void navigator.clipboard.writeText(`${base}archives/${id}`).then(
      () => toastManager.add({ type: "success", title: "Link copied" }),
      (error: unknown) => reportFailure("Couldn't copy the link", error),
    );
  };
  const leave = async () => {
    if (conversation.is_private) {
      const confirmed = await requestConfirmDialog(
        `Leave ${title}? It's private, so someone will need to add you back.`,
        { variant: "destructive" },
      );
      if (confirmed !== true) return;
    }
    const left = await leaveSlackConversation(id).then(
      () => true,
      (error: unknown) => {
        reportFailure(`Couldn't leave ${title}`, error);
        return false;
      },
    );
    if (!left) return;
    toastManager.add({
      type: "success",
      title: `Left ${title}`,
      ...(conversation.is_private
        ? {}
        : {
            actionProps: {
              children: "Undo",
              onClick: () =>
                void joinSlackConversation(id).catch((error: unknown) =>
                  reportFailure(`Couldn't rejoin ${title}`, error),
                ),
            },
          }),
    });
  };

  return (
    <Menu open modal={false} onOpenChange={(open) => !open && onClose()}>
      <MenuPopup
        anchor={target.anchor}
        align="start"
        finalFocus={() => target.returnFocus}
        aria-label={`${title} options`}
      >
        <MenuItem
          onClick={() =>
            updateSlackSidebar({
              type: "moveConversation",
              conversation: id,
              section: starred ? homeSection(conversation) : "starred",
            })
          }
        >
          {starred ? <StarOffIcon /> : <StarIcon />}
          {starred ? "Unstar" : "Star"}
        </MenuItem>
        <MenuSub>
          <MenuSubTrigger>
            <FolderInputIcon />
            Move to section
          </MenuSubTrigger>
          <MenuSubPopup>
            {destinations.map((section) => (
              <MenuItem
                key={section.id}
                onClick={() =>
                  updateSlackSidebar({
                    type: "moveConversation",
                    conversation: id,
                    section: section.id,
                  })
                }
              >
                {section.label}
              </MenuItem>
            ))}
            {destinations.length > 0 ? <MenuSeparator /> : null}
            <MenuItem onClick={onNewSection}>
              <PlusIcon />
              New section…
            </MenuItem>
          </MenuSubPopup>
        </MenuSub>
        <MenuItem
          onClick={() => updateSlackSidebar({ type: "setMuted", conversation: id, muted: !muted })}
        >
          {muted ? <BellIcon /> : <BellOffIcon />}
          {muted ? "Unmute" : "Mute"}
        </MenuItem>
        <MenuItem
          onClick={() =>
            updateSlackSidebar({ type: "setHidden", conversation: id, hidden: !hidden })
          }
        >
          {hidden ? <EyeIcon /> : <EyeOffIcon />}
          {hidden ? "Show in sidebar" : "Hide from sidebar"}
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={markRead}>
          <CheckIcon />
          Mark as read
          {canWrite ? null : <MenuItemDetail>Panther only</MenuItemDetail>}
        </MenuItem>
        <MenuItem onClick={copyLink}>
          <LinkIcon />
          Copy link
        </MenuItem>
        {isChannel ? (
          <>
            <MenuSeparator />
            <MenuItem variant="destructive" disabled={!canWrite} onClick={() => void leave()}>
              <LogOutIcon />
              Leave channel
            </MenuItem>
          </>
        ) : null}
        {canWrite ? null : (
          <MenuItem onClick={() => void reconnectSlack()}>
            <RefreshCwIcon />
            Reconnect Slack to enable
            <MenuItemDetail>{writeScope(conversation)}</MenuItemDetail>
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}

function SectionNameDialog({
  dialog,
  onClose,
}: {
  readonly dialog: NameDialog;
  readonly onClose: () => void;
}) {
  const [value, setValue] = useState(dialog.mode === "rename" ? dialog.name : "");
  const trimmed = value.trim();
  const submit = () => {
    if (trimmed === "") return;
    if (dialog.mode === "rename") {
      updateSlackSidebar({ type: "renameSection", id: dialog.id, name: trimmed });
    } else {
      const id = newSectionId();
      updateSlackSidebar({ type: "createSection", id, name: trimmed });
      if (dialog.fileConversation !== null) {
        updateSlackSidebar({
          type: "moveConversation",
          conversation: dialog.fileConversation,
          section: id,
        });
      }
    }
    onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="sm:max-w-sm">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{dialog.mode === "rename" ? "Rename section" : "New section"}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <Input
              autoFocus
              aria-label="Section name"
              placeholder="e.g. Customers"
              maxLength={MAX_SECTION_NAME}
              value={value}
              onChange={(event) => setValue(event.currentTarget.value)}
            />
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={trimmed === ""}>
              {dialog.mode === "rename" ? "Save" : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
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
