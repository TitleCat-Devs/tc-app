import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import {
  ArrowUpIcon,
  BotMessageSquareIcon,
  MinusIcon,
  SendHorizontalIcon,
  XIcon,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { Toggle } from "../../components/ui/toggle";
import { shortcutLabelForCommand } from "../../keybindings";
import { isEditableFocused } from "../../lib/editableFocus";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { registerCommands } from "../../shortcuts/dispatcher";
import { useQuietThreadShell } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { sessionActivity } from "../home/homeLogic";
import { ItemKindIcon } from "../links/ItemPresence";
import { overlayOwnsKeys } from "../pageShortcuts";
import {
  clearSelection,
  readSelection,
  removeSelected,
  type SelectableItem,
  useSelection,
} from "../selection/selectionStore";
import { SELECT_CLICK_LABEL } from "../selection/useSelectable";
import { useSessionPanel } from "../sessions/sessionPanelStore";
import { setFloatingChatDraft, setFloatingChatOpen, useFloatingChat } from "./floatingChatStore";
import { kindNoun } from "./selectionPrompt";
import { useSendSelectionToSession, useStartSelectionSession } from "./startSelectionSession";

const CARD_SELECTOR = "[data-floating-chat]";
const PANTHER_PANEL_THREAD_ID = ThreadId.make("panther-panel");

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

/**
 * The session currently active in Panther's right panel: reads T3's `useRightPanelStore` for
 * `panther-panel` first, falling back to `sessionPanelStore`.
 */
function useActivePanelSession(): ScopedThreadRef | null {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const panelHostRef =
    primaryEnvironmentId === null
      ? null
      : scopeThreadRef(primaryEnvironmentId, PANTHER_PANEL_THREAD_ID);
  const rightPanelSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, panelHostRef),
  );
  const legacySession = useSessionPanel(
    (state) =>
      (state.open && state.tabs.find((tab) => scopedThreadKey(tab) === state.active)) || null,
  );
  if (rightPanelSurface?.kind === "thread" && primaryEnvironmentId !== null) {
    return scopeThreadRef(primaryEnvironmentId, rightPanelSurface.threadId);
  }
  if (rightPanelSurface?.kind === "linked-thread") {
    return scopeThreadRef(rightPanelSurface.environmentId, rightPanelSurface.threadId);
  }
  return legacySession;
}

/** The page header's way into the quick-prompt launcher, beside the sessions toggle. */
export function FloatingChatToggle() {
  const open = useFloatingChat((state) => state.open);
  const shortcut = useChatShortcutLabel();
  return (
    <SharedTooltipTrigger
      label={shortcut ? `Ask agent (${shortcut})` : "Ask agent"}
      side="bottom"
      render={<span className="flex shrink-0" />}
    >
      <Toggle
        variant="ghost"
        size="sm"
        pressed={open}
        aria-label="Ask agent"
        onPressedChange={(pressed) => (pressed ? openFloatingChat() : collapseFloatingChat())}
      >
        <BotMessageSquareIcon className="size-4" />
      </Toggle>
    </SharedTooltipTrigger>
  );
}

/**
 * The cross-page selection pill and compact quick-prompt launcher over a Workspace page. Every
 * session runs in the right panel; this only launches a new one or feeds the active panel session.
 */
export function FloatingChat() {
  useFloatingChatKeys();
  const open = useFloatingChat((state) => state.open);
  const selection = useSelection();
  if (!open && selection.length === 0) return null;
  return (
    <div className="pointer-events-none absolute inset-x-4 top-[calc(var(--workspace-topbar-height)+--spacing(4))] bottom-4 z-30 flex flex-col items-end justify-end">
      {open ? (
        <QuickPromptCard selection={selection} />
      ) : (
        <SelectionPill count={selection.length} />
      )}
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
        label={shortcut ? `Ask agent (${shortcut})` : "Ask agent"}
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

function sessionState(shell: ReturnType<typeof useQuietThreadShell>) {
  return {
    title: shell?.title ?? "",
    status: (shell ? sessionActivity(shell)?.state : undefined) ?? ("idle" as const),
  };
}

function QuickPromptCard({ selection }: { readonly selection: ReadonlyArray<SelectableItem> }) {
  const startSelection = useStartSelectionSession();
  const sendToSession = useSendSelectionToSession();
  const panelSession = useActivePanelSession();
  const panelShell = useQuietThreadShell(panelSession);
  const draft = useFloatingChat((state) => state.draft);
  const [busy, setBusy] = useState<"start" | "send" | null>(null);

  const canStart = draft.trim().length > 0 && busy === null;
  const canSendToOpen =
    panelSession !== null && (draft.trim().length > 0 || selection.length > 0) && busy === null;

  const finish = (items: ReadonlyArray<SelectableItem>) => {
    for (const item of items) removeSelected(item.key);
    setFloatingChatDraft("");
    collapseFloatingChat();
  };

  const startNew = async () => {
    if (!canStart) return;
    setBusy("start");
    const items = [...selection];
    const ref = await startSelection(draft, items);
    setBusy(null);
    if (ref !== null) finish(items);
  };

  const sendToOpen = async () => {
    if (!canSendToOpen || panelSession === null) return;
    setBusy("send");
    const items = [...selection];
    const sent = await sendToSession(panelSession, draft, items, sessionState(panelShell));
    setBusy(null);
    if (sent) finish(items);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const owner = event.target instanceof Element ? event.target.closest(CARD_SELECTOR) : null;
    // Escape in a menu or popup inside the card closes that first.
    if (
      owner === null ||
      (event.target as Element).closest('[role="menu"],[role="listbox"],[data-slot$="popup"]')
    ) {
      return;
    }
    event.preventDefault();
    collapseFloatingChat();
  };

  const panelTitle = panelShell?.title || "open session";

  return (
    <section
      data-floating-chat
      role="dialog"
      aria-label="Ask agent"
      onKeyDown={onKeyDown}
      className="pointer-events-auto flex max-h-full w-110 max-w-full flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-xl/10"
    >
      <header className="flex h-10 shrink-0 items-center gap-1 border-b ps-3 pe-1.5">
        <BotMessageSquareIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">Ask agent</h2>
        <HeaderButton label="Collapse (Esc)" onClick={collapseFloatingChat}>
          <MinusIcon />
        </HeaderButton>
      </header>
      {selection.length > 0 ? (
        <div className="max-h-40 shrink-0 overflow-y-auto border-b bg-muted/40 px-3 py-2">
          <SelectedItemChips selection={selection} />
        </div>
      ) : null}
      <form
        className="flex flex-col gap-2 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          void startNew();
        }}
      >
        <textarea
          autoFocus
          value={draft}
          disabled={busy !== null}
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
              void startNew();
            }
          }}
          className="field-sizing-content max-h-48 min-h-16 w-full resize-none bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        {selection.length === 0 ? (
          <p className="truncate text-muted-foreground text-xs">
            {SELECT_CLICK_LABEL} emails, messages, issues or events to bring them in.
          </p>
        ) : null}
        <div className="flex items-center justify-end gap-2">
          {panelSession === null ? null : (
            <SharedTooltipTrigger
              label={`Send to “${panelTitle}”`}
              side="top"
              render={
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="min-w-0"
                  disabled={!canSendToOpen}
                  onClick={() => void sendToOpen()}
                />
              }
            >
              {busy === "send" ? <Spinner size="sm" /> : <SendHorizontalIcon />}
              <span className="max-w-44 truncate">Send to “{panelTitle}”</span>
            </SharedTooltipTrigger>
          )}
          <Button type="submit" size="sm" className="shrink-0" disabled={!canStart}>
            {busy === "start" ? <Spinner size="sm" /> : <ArrowUpIcon />}
            Start session
          </Button>
        </div>
      </form>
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
