import { useAtomValue } from "@effect/atom-react";
import { STATIC_KEYBINDING_COMMANDS, type KeybindingCommand } from "@t3tools/contracts";
import { use, useEffectEvent, useLayoutEffect, type RefObject } from "react";

import { HiddenThreadContext } from "../components/chat/backgroundThread";
import { isContextMenuOpen } from "../contextMenuFallback";
import { shortcutLabelForCommand } from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { isElementOfAnyWindow, useOwnerWindow } from "../lib/ownerWindow";
import { isModelPickerOpen } from "../modelPickerVisibility";
import {
  type CommandHandler,
  type CommandHandlers,
  registerCommands,
} from "../shortcuts/dispatcher";
import { primaryServerKeybindingsAtom } from "../state/server";
import { usePantherPanelHost } from "./panel/pantherRouter";

const PAGE_CONTEXTS = {
  mail: "mailPageOpen",
  crm: "crmIssuePageOpen",
} as const;
type Page = keyof typeof PAGE_CONTEXTS;

// The Settings modal is matched too: Workspace pages stay mounted under it.
const OVERLAY_SELECTOR =
  '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[aria-modal="true"],[data-slot$="popup"]';

/** Whether a dialog, menu, listbox or popover has the keys, so page shortcuts stand aside. */
export function overlayOwnsKeys(event: KeyboardEvent): boolean {
  return event.target instanceof Element && event.target.closest(OVERLAY_SELECTOR) !== null;
}

const KEYBOARD_OWNERS = [
  '[role="searchbox"]',
  '[role="combobox"]',
  '[role="grid"]',
  '[data-workspace-area="composer"]',
  "[data-keybinding-capture]",
  "[data-terminal-owner]",
  '[role="application"]',
  "iframe",
  "webview",
  "[data-panther-webview-host]",
  "[data-browser-surface-overlay]",
  "[data-preview-viewport]",
  "[data-server-browser-surface]",
].join(",");

function insidePopup(target: Element, owner?: HTMLElement): boolean {
  // On narrow layouts the entire tab strip lives inside a sheet. Nested popups still own their keys.
  const overlay = target.closest(OVERLAY_SELECTOR);
  if (!overlay || (owner && overlay.contains(owner))) return false;
  return !overlay.matches('[data-slot="sheet-popup"]:has([data-preview-panel-mode="sheet"])');
}

function ownsWorkspaceKeys(target: EventTarget | null): boolean {
  if (!isElementOfAnyWindow(target)) return false;
  return isEditableFocused(target) || !!target.closest(KEYBOARD_OWNERS) || insidePopup(target);
}

/** Custom bindings can drop their default focus conditions, including midway through a jump. */
export function workspaceShortcutBlocked(event: KeyboardEvent, emptyPrompt = false): boolean {
  return (
    isContextMenuOpen() ||
    isModelPickerOpen() ||
    (emptyPrompt ? overlayOwnsKeys(event) : ownsWorkspaceKeys(event.target)) ||
    (event.target !== document.activeElement && ownsWorkspaceKeys(document.activeElement))
  );
}

/** Use the same command as a browser tab, but revalidate only the active view's data. */
export function usePageRefresh(
  refresh: (() => void) | null | undefined,
  scope?: RefObject<HTMLElement | null>,
) {
  const view = useOwnerWindow();
  const panel = usePantherPanelHost();
  const hidden = use(HiddenThreadContext);
  const enabled = !!refresh && !hidden && panel?.active !== false;
  const reload = useEffectEvent(() => refresh?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe the visible page to the owning window's shortcut dispatcher
  useLayoutEffect(() => {
    if (!enabled) return;
    return registerCommands(
      {
        "preview.refresh": (event) => {
          const { target } = event;
          if (scope && (!isElementOfAnyWindow(target) || !scope.current?.contains(target)))
            return false;
          if (
            isElementOfAnyWindow(target) &&
            target.closest(
              '[data-terminal-owner], [data-preview-viewport], [data-workspace-area="composer"]',
            )
          )
            return false;
          // Even when a dialog owns focus, don't let the browser reload the app behind it.
          event.preventDefault();
          if (event.repeat || isContextMenuOpen() || isModelPickerOpen()) return;
          if (isElementOfAnyWindow(target) && insidePopup(target, scope?.current ?? undefined))
            return;
          reload();
        },
      },
      {
        capture: true,
        view,
        context: () => ({ previewFocus: true }),
      },
    );
  }, [enabled, view, scope]);
}

/**
 * Registers a Workspace page's `panther.<page>.*` keybinding commands while it is mounted. `run`
 * returns false to decline a command (nothing to act on), leaving the key to others. `onKeyDown`
 * is for keys that are not commands, such as Escape.
 */
export function registerPageCommands(
  page: Page,
  run: (command: KeybindingCommand, event: KeyboardEvent) => boolean | void,
  onKeyDown?: CommandHandler,
): () => void {
  const commands: CommandHandlers = {};
  for (const command of STATIC_KEYBINDING_COMMANDS) {
    if (!command.startsWith(`panther.${page}.`)) continue;
    commands[command] = (event) => {
      if (run(command, event) === false) return false;
      event.preventDefault();
    };
  }
  return registerCommands(commands, {
    when: (event) => !workspaceShortcutBlocked(event),
    context: () => ({ [PAGE_CONTEXTS[page]]: true }),
    ...(onKeyDown ? { onKeyDown } : {}),
  });
}

/** The current shortcut for a page command, for tooltips and hints. */
export function usePageShortcutLabel(page: Page, command: KeybindingCommand | null): string | null {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  return shortcutLabelForCommand(keybindings, command, {
    context: { [PAGE_CONTEXTS[page]]: true },
  });
}
