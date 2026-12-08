import { useAtomValue } from "@effect/atom-react";
import { STATIC_KEYBINDING_COMMANDS, type KeybindingCommand } from "@t3tools/contracts";

import { shortcutLabelForCommand } from "../keybindings";
import {
  type CommandHandler,
  type CommandHandlers,
  registerCommands,
} from "../shortcuts/dispatcher";
import { primaryServerKeybindingsAtom } from "../state/server";

const PAGE_CONTEXTS = {
  mail: "mailPageOpen",
  calendar: "calendarPageOpen",
  slack: "slackPageOpen",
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
    when: (event) => !overlayOwnsKeys(event),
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
