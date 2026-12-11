import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  ArrowUpIcon,
  BotMessageSquareIcon,
  MinusIcon,
  PanelRightOpenIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useState } from "react";

import WorkflowThreadPane from "../../components/workflows/WorkflowThreadPane";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { Toggle } from "../../components/ui/toggle";
import { shortcutLabelForCommand } from "../../keybindings";
import { isEditableFocused } from "../../lib/editableFocus";
import { cn } from "../../lib/utils";
import { registerCommands } from "../../shortcuts/dispatcher";
import { useQuietThreadShell } from "../../state/entities";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { sessionActivity } from "../home/homeLogic";
import { ItemKindIcon } from "../links/ItemPresence";
import { SessionLinkedItems } from "../links/SessionLinkedItems";
import { overlayOwnsKeys } from "../pageShortcuts";
import { openSessionInPanel, useSessionPanel } from "../sessions/sessionPanelStore";
import {
  clearSelection,
  readSelection,
  removeSelected,
  type SelectableItem,
  useSelection,
} from "../selection/selectionStore";
import { SELECT_CLICK_LABEL } from "../selection/useSelectable";
import {
  readFloatingChatOpen,
  setFloatingChatDraft,
  setFloatingChatOpen,
  showSessionInFloatingChat,
  useFloatingChat,
} from "./floatingChatStore";
import { kindNoun } from "./selectionPrompt";
import { addSelectionToSession, useStartSelectionSession } from "./startSelectionSession";

const CARD_SELECTOR = "[data-floating-chat]";

// Where focus was before the card took it, so collapsing hands it back.
let returnFocus: HTMLElement | null = null;

function focusCard() {
  if (!(document.activeElement instanceof HTMLElement)) returnFocus = null;
  else if (!document.activeElement.closest(CARD_SELECTOR)) returnFocus = document.activeElement;
  requestAnimationFrame(() => {
    document
      .querySelector<HTMLElement>(
        `${CARD_SELECTOR} textarea, ${CARD_SELECTOR} [contenteditable="true"]`,
      )
      ?.focus();
  });
}

function openFloatingChat() {
  setFloatingChatOpen(true);
  focusCard();
}

function collapseFloatingChat() {
  setFloatingChatOpen(false);
  if (returnFocus?.isConnected) returnFocus.focus();
  returnFocus = null;
}

const inCard = (event: Event) =>
  event.target instanceof Element && event.target.closest(CARD_SELECTOR) !== null;

/** The chat shortcut, and Escape clearing a selection when nothing else has the key. */
function useFloatingChatKeys() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers with the shortcut dispatcher while a Workspace page is mounted
  useEffect(
    () =>
      registerCommands(
        {
          "panther.chat.open": (event) => {
            event.preventDefault();
            openFloatingChat();
          },
        },
        {
          when: (event) => inCard(event) || !overlayOwnsKeys(event),
          onKeyDown: (event) => {
            if (
              event.key !== "Escape" ||
              readSelection().length === 0 ||
              overlayOwnsKeys(event) ||
              isEditableFocused(event.target)
            ) {
              return false;
            }
            event.preventDefault();
            clearSelection();
          },
        },
      ),
    [],
  );
}

function useChatShortcutLabel() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  return shortcutLabelForCommand(keybindings, "panther.chat.open");
}

/** The page header's way into the chat, beside the sessions toggle. */
export function FloatingChatToggle() {
  const open = useFloatingChat((state) => state.open);
  const shortcut = useChatShortcutLabel();
  return (
    <SharedTooltipTrigger
      label={shortcut ? `Agent chat (${shortcut})` : "Agent chat"}
      side="bottom"
      render={<span className="flex shrink-0" />}
    >
      <Toggle
        variant="ghost"
        size="sm"
        pressed={open}
        aria-label="Agent chat"
        onPressedChange={(pressed) => (pressed ? openFloatingChat() : collapseFloatingChat())}
      >
        <BotMessageSquareIcon className="size-4" />
      </Toggle>
    </SharedTooltipTrigger>
  );
}

/**
 * The floating agent chat over a Workspace page: a pill while items are selected, a card when
 * open. Shown only when it has something to show, so it never sits on a page's own controls.
 */
export function FloatingChat() {
  useFloatingChatKeys();
  const open = useFloatingChat((state) => state.open);
  const selection = useSelection();
  if (!open && selection.length === 0) return null;
  return (
    <div className="pointer-events-none absolute inset-x-4 top-[calc(var(--workspace-topbar-height)+--spacing(4))] bottom-4 z-30 flex flex-col items-end justify-end">
      {open ? <ChatCard selection={selection} /> : <SelectionPill count={selection.length} />}
    </div>
  );
}

function SelectionPill({ count }: { readonly count: number }) {
  const shortcut = useChatShortcutLabel();
  return (
    <div
      role="group"
      aria-label="Selected items"
      className="pointer-events-auto flex items-center gap-1 rounded-full border bg-popover py-1 ps-3 pe-1 text-popover-foreground text-sm shadow-lg/10"
    >
      <span className="tabular-nums" aria-live="polite">
        {count} selected
      </span>
      <SharedTooltipTrigger
        label={shortcut ? `Open the agent chat (${shortcut})` : "Open the agent chat"}
        side="top"
        render={<Button size="sm-pill" className="ms-1" onClick={openFloatingChat} />}
      >
        <BotMessageSquareIcon />
        Ask agent
      </SharedTooltipTrigger>
      <Button
        size="icon-sm-pill"
        variant="ghost"
        aria-label="Clear selection"
        onClick={clearSelection}
      >
        <XIcon />
      </Button>
    </div>
  );
}

/** The session open in the side panel, as another place to add the selection. */
function usePanelSession() {
  return useSessionPanel(
    (state) =>
      (state.open && state.tabs.find((tab) => scopedThreadKey(tab) === state.active)) || null,
  );
}

function sessionState(shell: ReturnType<typeof useQuietThreadShell>) {
  return {
    title: shell?.title ?? "",
    status: (shell ? sessionActivity(shell)?.state : undefined) ?? ("idle" as const),
  };
}

function ChatCard({ selection }: { readonly selection: ReadonlyArray<SelectableItem> }) {
  const session = useFloatingChat((state) => state.session);
  const shell = useQuietThreadShell(session);
  const title = session === null ? "New session" : shell?.title || "Session";

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const owner = event.target instanceof Element ? event.target.closest(CARD_SELECTOR) : null;
    // Escape in a menu or popup inside the chat closes that first.
    if (
      owner === null ||
      (event.target as Element).closest('[role="menu"],[role="listbox"],[data-slot$="popup"]')
    ) {
      return;
    }
    event.preventDefault();
    collapseFloatingChat();
  };

  return (
    <section
      data-floating-chat
      role="dialog"
      aria-label="Agent chat"
      onKeyDown={onKeyDown}
      className={cn(
        "pointer-events-auto flex max-h-full w-110 max-w-full flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-xl/10",
        session !== null && "h-160",
      )}
    >
      <header className="flex h-10 shrink-0 items-center gap-1 border-b ps-3 pe-1.5">
        <BotMessageSquareIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{title}</h2>
        {session === null ? null : (
          <>
            <HeaderButton
              label="Move to the side panel"
              onClick={() => {
                openSessionInPanel(session);
                showSessionInFloatingChat(null);
                collapseFloatingChat();
              }}
            >
              <PanelRightOpenIcon />
            </HeaderButton>
            <HeaderButton
              label="New session"
              onClick={() => {
                showSessionInFloatingChat(null);
                focusCard();
              }}
            >
              <SquarePenIcon />
            </HeaderButton>
          </>
        )}
        <HeaderButton label="Collapse (Esc)" onClick={collapseFloatingChat}>
          <MinusIcon />
        </HeaderButton>
      </header>
      {selection.length > 0 ? <SelectionTray selection={selection} session={session} /> : null}
      {session === null ? (
        <NewSessionComposer selection={selection} />
      ) : (
        <>
          <SessionLinkedItems sessionKey={scopedThreadKey(session)} />
          <div className="relative flex min-h-0 flex-1 flex-col">
            <WorkflowThreadPane
              key={scopedThreadKey(session)}
              viaEnvironmentId={session.environmentId}
              threadRef={session}
            />
          </div>
        </>
      )}
    </section>
  );
}

function HeaderButton({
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
      side="top"
      render={<Button size="icon-xs" variant="ghost" aria-label={label} onClick={onClick} />}
    >
      {children}
    </SharedTooltipTrigger>
  );
}

function SelectedItemChips({ selection }: { readonly selection: ReadonlyArray<SelectableItem> }) {
  return (
    <ul aria-label="Selected items" className="flex flex-wrap gap-1">
      {selection.map((item) => {
        const title = item.title || "Untitled";
        return (
          <li
            key={item.key}
            className="flex h-6 max-w-full min-w-0 items-center rounded-md border bg-background text-xs"
          >
            <span className="flex min-w-0 items-center gap-1.5 ps-1.5 pe-0.5">
              <ItemKindIcon kind={item.kind} className="size-3 text-muted-foreground" />
              <span className="max-w-52 truncate">
                <span className="sr-only">{kindNoun(item.kind)}: </span>
                {title}
              </span>
            </span>
            <button
              type="button"
              aria-label={`Remove ${title}`}
              className="me-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-ring hover:bg-accent hover:text-foreground focus-visible:outline-2 *:size-3"
              onClick={() => removeSelected(item.key)}
            >
              <XIcon />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The selected items, and where they can go: into the session the card shows, or the one open in
 * the side panel. With no session in the card they ride along with the new session's first message.
 */
function SelectionTray({
  selection,
  session,
}: {
  readonly selection: ReadonlyArray<SelectableItem>;
  readonly session: ScopedThreadRef | null;
}) {
  const panelSession = usePanelSession();
  const panelShell = useQuietThreadShell(panelSession);
  const cardShell = useQuietThreadShell(session);
  const [adding, setAdding] = useState(false);
  const panelTarget =
    panelSession !== null &&
    (session === null || scopedThreadKey(panelSession) !== scopedThreadKey(session))
      ? panelSession
      : null;

  const add = async (target: ScopedThreadRef, shell: ReturnType<typeof useQuietThreadShell>) => {
    if (adding) return;
    setAdding(true);
    const items = [...selection];
    await addSelectionToSession(target, items, sessionState(shell));
    for (const item of items) removeSelected(item.key);
    setAdding(false);
    if (target === session) focusCard();
  };

  const count = selection.length === 1 ? "it" : `these ${selection.length}`;
  return (
    <div className="flex max-h-40 shrink-0 flex-col gap-2 overflow-y-auto border-b bg-muted/40 px-3 py-2">
      <SelectedItemChips selection={selection} />
      {session === null && panelTarget === null ? null : (
        <div className="flex flex-wrap items-center gap-1.5">
          {session === null ? null : (
            <Button size="xs" disabled={adding} onClick={() => void add(session, cardShell)}>
              {adding ? <Spinner size="sm" /> : null}
              Add {count} to this session
            </Button>
          )}
          {panelTarget === null ? null : (
            <Button
              size="xs"
              variant="outline"
              disabled={adding}
              className="min-w-0"
              onClick={() => void add(panelTarget, panelShell)}
            >
              <span className="truncate">
                Add to “{panelShell?.title || "the panel's session"}”
              </span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function NewSessionComposer({ selection }: { readonly selection: ReadonlyArray<SelectableItem> }) {
  const start = useStartSelectionSession();
  const draft = useFloatingChat((state) => state.draft);
  const [starting, setStarting] = useState(false);
  const canSend = draft.trim().length > 0 && !starting;

  const send = async () => {
    if (!canSend) return;
    setStarting(true);
    const items = [...selection];
    const ref = await start(draft, items);
    setStarting(false);
    if (ref === null) return;
    for (const item of items) removeSelected(item.key);
    setFloatingChatDraft("");
    if (readFloatingChatOpen()) showSessionInFloatingChat(ref);
    else openSessionInPanel(ref);
  };

  return (
    <form
      className="flex flex-col gap-2 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <textarea
        autoFocus
        value={draft}
        disabled={starting}
        aria-label="Message your agent"
        placeholder={
          selection.length > 0
            ? `What should your agent do with ${selection.length === 1 ? "this" : "these"}?`
            : "Ask your agent anything…"
        }
        onChange={(event) => setFloatingChatDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }}
        className="field-sizing-content max-h-48 min-h-16 w-full resize-none bg-transparent text-sm outline-none placeholder:text-muted-foreground"
      />
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
          {SELECT_CLICK_LABEL} emails, messages, issues or events to bring them in.
        </p>
        <Button type="submit" size="icon-sm-pill" aria-label="Start session" disabled={!canSend}>
          {starting ? <Spinner size="sm" /> : <ArrowUpIcon />}
        </Button>
      </div>
    </form>
  );
}
