import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { Maximize2Icon, Minimize2Icon, SquareArrowOutUpRightIcon, XIcon } from "lucide-react";
import { useEffect } from "react";

import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../../components/chat/composerFocusRedirect";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { resolveShortcutCommand } from "../../keybindings";
import { isRightPanelShortcutBlockedByContextMenu } from "../../shortcuts/rightPanelShortcuts";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { PreviewPanelShell } from "../../components/preview/PreviewPanelShell";
import WorkflowThreadPane from "../../components/workflows/WorkflowThreadPane";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { useQuietThreadShell, useVisibleThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { isBriefThread } from "../ai/briefPrompt";
import { sessionActivity } from "../home/homeLogic";
import { SessionLinkedItems } from "../links/SessionLinkedItems";
import {
  closeSessionTab,
  openSessionInPanel,
  selectSessionTab,
  setSessionPanelOpen,
  readSessionPanelOpen,
  toggleSessionPanelMaximized,
  useSessionPanel,
} from "./sessionPanelStore";

const RECENT_LIMIT = 12;

/**
 * T3's right-panel shortcuts drive the session panel on Panther pages. The embedded chat leaves
 * them to the document, as a side chat does.
 */
export function useSessionPanelShortcuts() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- document keydown listener for the panel shortcuts, as the pull-request page has
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isCommandPaletteOpen()) return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: { isWeb: !isElectron, isDesktop: isElectron },
      });
      if (isRightPanelShortcutBlockedByContextMenu(command)) return;
      if (command !== "rightPanel.toggle" && command !== "rightPanel.toggleMaximized") return;
      if (document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null) return;
      event.preventDefault();
      if (event.repeat) return;
      if (command === "rightPanel.toggle") setSessionPanelOpen(!readSessionPanelOpen());
      else toggleSessionPanelMaximized();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [keybindings]);
}

/**
 * Agent sessions beside any Panther page, as T3's side chat sits beside a thread: the page stays
 * in the middle while you work the session on the right, and the tabs follow you between pages.
 */
export function SessionPanel() {
  const open = useSessionPanel((state) => state.open);
  const maximized = useSessionPanel((state) => state.maximized);
  const tabs = useSessionPanel((state) => state.tabs);
  const active = useSessionPanel((state) => state.active);
  if (!open) return null;
  const activeRef = tabs.find((tab) => scopedThreadKey(tab) === active) ?? null;
  return (
    <PreviewPanelShell
      mode="inline"
      maximized={maximized}
      workspaceArea
      workspaceLabel="Sessions"
      widthStorageKey="panther:session-panel-width"
      defaultWidth={560}
    >
      <div
        className={cn(
          "flex h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 border-b pr-2 pl-1",
          isElectron && "drag-region",
        )}
      >
        <div
          role="tablist"
          aria-label="Open sessions"
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [-webkit-app-region:no-drag] [scrollbar-width:none]"
        >
          {tabs.map((tab) => (
            <SessionTab key={scopedThreadKey(tab)} threadRef={tab} selected={tab === activeRef} />
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
          {activeRef ? <OpenFullButton threadRef={activeRef} /> : null}
          <SharedTooltipTrigger
            label={maximized ? "Restore panel size" : "Maximize panel"}
            side="bottom"
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={maximized ? "Restore panel size" : "Maximize panel"}
                onClick={toggleSessionPanelMaximized}
              />
            }
          >
            {maximized ? <Minimize2Icon /> : <Maximize2Icon />}
          </SharedTooltipTrigger>
        </div>
      </div>
      {activeRef ? <SessionLinkedItems sessionKey={scopedThreadKey(activeRef)} /> : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {activeRef ? (
          <WorkflowThreadPane
            key={scopedThreadKey(activeRef)}
            viaEnvironmentId={activeRef.environmentId}
            threadRef={activeRef}
          />
        ) : (
          <RecentSessions />
        )}
      </div>
    </PreviewPanelShell>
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
  const key = scopedThreadKey(threadRef);
  const title = shell?.title || "Session";
  const activity = shell ? sessionActivity(shell) : undefined;
  return (
    <div
      className={cn(
        "group/tab flex h-7 max-w-52 min-w-0 shrink-0 items-center rounded-md text-sm",
        selected
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch rounded-md pl-2 outline-ring focus-visible:outline-2"
        onClick={() => selectSessionTab(key)}
      >
        {activity ? (
          <span
            aria-label={activity.label}
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              activity.state === "needs-you" ? "bg-warning" : "bg-info",
            )}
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
          aria-label={`Close ${title}`}
          onClick={() => closeSessionTab(key)}
        >
          <XIcon />
        </Button>
      </span>
    </div>
  );
}

function OpenFullButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const navigate = useNavigate();
  return (
    <SharedTooltipTrigger
      label="Open as a full page"
      side="bottom"
      render={
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Open as a full page"
          onClick={() =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(threadRef),
            })
          }
        />
      }
    >
      <SquareArrowOutUpRightIcon />
    </SharedTooltipTrigger>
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

/** With no session open: the latest ones to pick from. New ones start from "Ask" on any item. */
function RecentSessions() {
  const threads = recentSessions(useVisibleThreadShells());
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3">
      <p className="px-2 pb-2 text-muted-foreground text-xs">
        Ask about any email, conversation or issue to start a session here, or open a recent one.
      </p>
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
