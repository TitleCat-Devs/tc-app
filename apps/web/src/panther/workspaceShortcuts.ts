import { isEditableFocused } from "../lib/editableFocus";
import { registerCommands } from "../shortcuts/dispatcher";

/** How long after "g" the second key still counts as part of the jump. */
const SEQUENCE_TIMEOUT_MS = 1500;
const MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "Shift"]);
const OWNS_KEYS = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]';

export function workspaceShortcutLabel(key: string): string {
  return `G then ${key.toUpperCase()}`;
}

/**
 * Gmail-style "g then letter" jumps between Workspace pages. T3 already binds mod+1…9 to thread
 * jumps on desktop, so these stay off modifier keys. Typing, dialogs and menus keep their keys.
 */
export function registerWorkspaceShortcuts<Target extends { readonly key: string }>(
  targets: ReadonlyArray<Target>,
  go: (target: Target) => void,
): () => void {
  let pendingSince: number | null = null;
  return registerCommands(
    {},
    {
      // Ahead of the pages' own single-key shortcuts, so "g m" never also switches Calendar to month.
      capture: true,
      onKeyDown: (event) => {
        if (MODIFIER_KEYS.has(event.key)) return false;
        const pending =
          pendingSince !== null && event.timeStamp - pendingSince < SEQUENCE_TIMEOUT_MS;
        pendingSince = null;
        if (
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.repeat ||
          event.isComposing ||
          isEditableFocused(event.target) ||
          (event.target instanceof Element && event.target.closest(OWNS_KEYS) !== null)
        ) {
          return false;
        }
        const target = pending ? targets.find(({ key }) => key === event.key) : undefined;
        if (target === undefined) {
          if (event.key === "g") pendingSince = event.timeStamp;
          return false;
        }
        event.preventDefault();
        event.stopPropagation();
        go(target);
        return true;
      },
    },
  );
}
