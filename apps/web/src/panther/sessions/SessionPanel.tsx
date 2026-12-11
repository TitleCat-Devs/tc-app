import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import {
  Maximize2Icon,
  Minimize2Icon,
  PanelRightCloseIcon,
  PlusIcon,
  SquareArrowOutUpRightIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../../components/chat/composerFocusRedirect";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../../keybindings";
import { isRightPanelShortcutBlockedByContextMenu } from "../../shortcuts/rightPanelShortcuts";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { PreviewPanelShell } from "../../components/preview/PreviewPanelShell";
import { RightPanelSheet } from "../../components/RightPanelSheet";
import WorkflowThreadPane from "../../components/workflows/WorkflowThreadPane";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { isElectron } from "../../env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { usePanelAnimationSettings, usePanelPresence } from "../../panelAnimations";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
import { useQuietThreadShell, useVisibleThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { isBriefThread } from "../ai/briefPrompt";
import { sessionActivity } from "../home/homeLogic";
import { SessionLinkedItems } from "../links/SessionLinkedItems";
import { NewSessionComposer } from "./NewSessionComposer";
import {
  closeSessionTab,
  NEW_SESSION_TAB,
  openNewSessionTab,
  openSessionInPanel,
  readSessionPanelActive,
  readSessionPanelOpen,
  selectSessionTab,
  setSessionPanelOpen,
  toggleSessionPanelMaximized,
  useSessionPanel,
} from "./sessionPanelStore";

const RECENT_LIMIT = 12;

/**
 * T3's right-panel shortcuts drive the session panel on Panther pages: toggle, maximize, a new
 * session tab and closing the shown tab. The embedded chat leaves them to the document, as a side
 * chat does.
 */
export function useSessionPanelShortcuts() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- document keydown listener for the panel shortcuts, as the pull-request page has
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isCommandPaletteOpen()) return;
      const open = readSessionPanelOpen();
      const command = resolveShortcutCommand(event, keybindings, {
        context: { isWeb: !isElectron, isDesktop: isElectron, rightPanelOpen: open },
      });
      if (isRightPanelShortcutBlockedByContextMenu(command)) return;
      if (document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null) return;
      const run = sessionPanelCommand(command, open);
      if (run === null) return;
      event.preventDefault();
      if (!event.repeat) run();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [keybindings]);
}

function sessionPanelCommand(command: string | null, open: boolean): (() => void) | null {
  switch (command) {
    case "rightPanel.toggle":
      return () => setSessionPanelOpen(!open);
    case "rightPanel.toggleMaximized":
      return toggleSessionPanelMaximized;
    case "rightPanel.new":
      return openNewSessionTab;
    case "rightPanel.close": {
      const active = readSessionPanelActive();
      return open && active !== null ? () => closeSessionTab(active) : null;
    }
    default:
      return null;
  }
}

/**
 * Agent sessions beside any Panther page, as T3's side chat sits beside a thread: the page stays
 * in the middle while you work the session on the right, and the tabs follow you between pages.
 */
export function SessionPanel() {
  return <SessionPanelFrame mainThread={null} besideThread={false} />;
}

/** The same panel beside a thread, whose own right panel stays T3's. */
export function ThreadSessionPanel({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  return <SessionPanelFrame mainThread={threadRef} besideThread />;
}

function SessionPanelFrame({
  mainThread,
  besideThread,
}: {
  /** The thread the main view shows, which the panel doesn't show a second time. */
  readonly mainThread: ScopedThreadRef | null;
  /** Beside a thread the panel can't take the whole width, as the thread's layout is T3's. */
  readonly besideThread: boolean;
}) {
  const open = useSessionPanel((state) => state.open);
  const maximized = useSessionPanel((state) => state.maximized) && !besideThread;
  const sheet = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  const { active: animated, durationMs } = usePanelAnimationSettings();
  const { present } = usePanelPresence(open && sheet, null, animated, "sessions", durationMs);
  const mainThreadKey = mainThread === null ? null : scopedThreadKey(mainThread);

  if (sheet) {
    return (
      <RightPanelSheet
        animationDurationMs={animated ? durationMs : 0}
        open={open}
        onClose={() => setSessionPanelOpen(false)}
      >
        {present ? (
          <PreviewPanelShell mode="sheet" workspaceArea workspaceLabel="Sessions">
            <SessionPanelBody
              mainThreadKey={mainThreadKey}
              canMaximize={false}
              shortcuts={!besideThread}
            />
          </PreviewPanelShell>
        ) : null}
      </RightPanelSheet>
    );
  }
  if (!open) return null;
  return (
    <PreviewPanelShell
      mode="inline"
      maximized={maximized}
      workspaceArea
      workspaceLabel="Sessions"
      widthStorageKey="panther:session-panel-width"
      defaultWidth={560}
    >
      <SessionPanelBody
        mainThreadKey={mainThreadKey}
        canMaximize={!besideThread}
        shortcuts={!besideThread}
      />
    </PreviewPanelShell>
  );
}

function SessionPanelBody({
  mainThreadKey,
  canMaximize,
  shortcuts,
}: {
  readonly mainThreadKey: string | null;
  readonly canMaximize: boolean;
  /** Whether the panel's shortcuts apply; beside a thread they drive T3's own panel. */
  readonly shortcuts: boolean;
}) {
  const maximized = useSessionPanel((state) => state.maximized);
  const tabs = useSessionPanel((state) => state.tabs);
  const newTab = useSessionPanel((state) => state.newTab);
  const active = useSessionPanel((state) => state.active);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const newShortcut = shortcuts
    ? shortcutLabelForCommand(keybindings, "rightPanel.new", { context: { rightPanelOpen: true } })
    : null;
  const activeRef = tabs.find((tab) => scopedThreadKey(tab) === active) ?? null;
  const activeKey = activeRef === null ? null : scopedThreadKey(activeRef);

  let content: ReactNode;
  if (active === NEW_SESSION_TAB && newTab) {
    content = <NewSessionComposer />;
  } else if (activeRef === null || activeKey === null) {
    content = <RecentSessions />;
  } else if (activeKey === mainThreadKey) {
    content = <OpenInMainView sessionKey={activeKey} />;
  } else {
    content = (
      <WorkflowThreadPane
        key={activeKey}
        viaEnvironmentId={activeRef.environmentId}
        threadRef={activeRef}
      />
    );
  }

  return (
    <>
      <div
        className={cn(
          "flex h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 border-b pr-2 pl-1",
          isElectron && "drag-region",
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-0.5 [-webkit-app-region:no-drag]">
          <div
            role="tablist"
            aria-label="Open sessions"
            className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
            onKeyDown={moveTabFocus}
          >
            {tabs.map((tab) => {
              const key = scopedThreadKey(tab);
              return <SessionTab key={key} threadRef={tab} selected={key === active} />;
            })}
            {newTab ? (
              <TabFrame
                tabKey={NEW_SESSION_TAB}
                title="New session"
                selected={active === NEW_SESSION_TAB}
              />
            ) : null}
          </div>
          <SharedTooltipTrigger
            label={newShortcut ? `New session (${newShortcut})` : "New session"}
            side="bottom"
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                className="shrink-0"
                aria-label="New session"
                onClick={openNewSessionTab}
              />
            }
          >
            <PlusIcon />
          </SharedTooltipTrigger>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
          {activeRef && activeKey !== mainThreadKey ? (
            <OpenFullButton threadRef={activeRef} />
          ) : null}
          {canMaximize ? (
            <ToolbarButton
              label={maximized ? "Restore panel size" : "Maximize panel"}
              onClick={toggleSessionPanelMaximized}
            >
              {maximized ? <Minimize2Icon /> : <Maximize2Icon />}
            </ToolbarButton>
          ) : null}
          <ToolbarButton label="Hide sessions" onClick={() => setSessionPanelOpen(false)}>
            <PanelRightCloseIcon />
          </ToolbarButton>
        </div>
      </div>
      {activeKey !== null && activeKey !== mainThreadKey ? (
        <SessionLinkedItems sessionKey={activeKey} />
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">{content}</div>
    </>
  );
}

/** Arrow keys move focus along the tabs; Enter or Space shows the focused one. */
function moveTabFocus(event: ReactKeyboardEvent<HTMLDivElement>) {
  const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
  if (step === 0) return;
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const index = tabs.findIndex((tab) => tab === document.activeElement);
  if (index === -1) return;
  event.preventDefault();
  tabs[(index + step + tabs.length) % tabs.length]?.focus();
}

function ToolbarButton({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={label}
      side="bottom"
      render={<Button size="icon-xs" variant="ghost" aria-label={label} onClick={onClick} />}
    >
      {children}
    </SharedTooltipTrigger>
  );
}

function SessionTab({
  threadRef,
  selected,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly selected: boolean;
}) {
  const shell = useQuietThreadShell(threadRef);
  const activity = shell ? sessionActivity(shell) : undefined;
  const unread =
    !selected && activity === undefined && shell !== null && hasUnseenCompletion(shell);
  return (
    <TabFrame
      tabKey={scopedThreadKey(threadRef)}
      title={shell?.title || "Session"}
      selected={selected}
      status={
        activity
          ? {
              label: activity.label,
              className: activity.state === "needs-you" ? "bg-warning" : "bg-info",
            }
          : unread
            ? { label: "Unread", className: "bg-foreground" }
            : null
      }
    />
  );
}

function TabFrame({
  tabKey,
  title,
  selected,
  status = null,
}: {
  readonly tabKey: string;
  readonly title: string;
  readonly selected: boolean;
  readonly status?: { readonly label: string; readonly className: string } | null;
}) {
  const closeOnMiddleClick = (event: ReactMouseEvent) => {
    if (event.button !== 1) return;
    event.preventDefault();
    closeSessionTab(tabKey);
  };
  return (
    <div
      className={cn(
        "group/tab flex h-7 max-w-52 min-w-0 shrink-0 items-center rounded-md text-sm",
        selected
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
      // Without this a middle press starts the browser's autoscroll.
      onMouseDown={(event) => {
        if (event.button === 1) event.preventDefault();
      }}
      onAuxClick={closeOnMiddleClick}
    >
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        tabIndex={selected ? 0 : -1}
        className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch rounded-md pl-2 outline-ring focus-visible:outline-2"
        onClick={() => selectSessionTab(tabKey)}
      >
        {status ? (
          <span
            aria-label={status.label}
            className={cn("size-1.5 shrink-0 rounded-full", status.className)}
          />
        ) : null}
        <span className="truncate">{title}</span>
      </button>
      <span
        className={cn(
          "mx-0.5 flex",
          !selected && "opacity-0 group-focus-within/tab:opacity-100 group-hover/tab:opacity-100",
        )}
      >
        <Button
          size="icon-xs"
          variant="ghost"
          tabIndex={-1}
          aria-label={`Close ${title}`}
          onClick={() => closeSessionTab(tabKey)}
        >
          <XIcon />
        </Button>
      </span>
    </div>
  );
}

/** Opens the session as the main view; the tab moves there, as T3's side-chat tabs do. */
function OpenFullButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const navigate = useNavigate();
  return (
    <ToolbarButton
      label="Open as a full page"
      onClick={() => {
        closeSessionTab(scopedThreadKey(threadRef));
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        });
      }}
    >
      <SquareArrowOutUpRightIcon />
    </ToolbarButton>
  );
}

function OpenInMainView({ sessionKey }: { readonly sessionKey: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-muted-foreground text-sm">This session is open in the main view.</p>
      <Button size="sm" variant="outline" onClick={() => closeSessionTab(sessionKey)}>
        Close tab
      </Button>
    </div>
  );
}

function recentSessions(threads: ReadonlyArray<EnvironmentThreadShell>) {
  return threads
    .filter(
      (thread) =>
        thread.archivedAt === null && thread.deletedAt === null && !isBriefThread(thread.source),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, RECENT_LIMIT);
}

/** With no session open: start one, or pick one of the latest. */
function RecentSessions() {
  const threads = recentSessions(useVisibleThreadShells());
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3">
      <div className="flex items-center gap-2 px-2 pb-2">
        <p className="min-w-0 flex-1 text-muted-foreground text-xs">
          Start a session, ask about any email, conversation or issue, or open a recent one.
        </p>
        <Button size="xs" variant="outline" onClick={openNewSessionTab}>
          <PlusIcon />
          New session
        </Button>
      </div>
      {threads.length === 0 ? (
        <p className="px-2 py-6 text-center text-muted-foreground text-sm">No sessions yet.</p>
      ) : (
        <ul className="flex flex-col">
          {threads.map((thread) => {
            const activity = sessionActivity(thread);
            return (
              <li key={`${thread.environmentId}:${thread.id}`}>
                <button
                  type="button"
                  className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-ring hover:bg-accent focus-visible:outline-2"
                  onClick={() =>
                    openSessionInPanel(scopeThreadRef(thread.environmentId, thread.id))
                  }
                >
                  <span
                    aria-hidden
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      activity?.state === "needs-you"
                        ? "bg-warning"
                        : activity?.state === "working"
                          ? "bg-info"
                          : "bg-transparent",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                  {activity ? (
                    <span className="shrink-0 text-muted-foreground text-xs">{activity.label}</span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
