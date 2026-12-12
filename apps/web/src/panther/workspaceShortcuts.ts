import type { KeybindingCommand } from "@t3tools/contracts";

import { shortcutLabelForCommand } from "../keybindings";
import { type CommandHandlers, registerCommands } from "../shortcuts/dispatcher";
import { workspaceShortcutBlocked } from "./pageShortcuts";

/** How long after "g" the second key still counts as part of the jump. */
const SEQUENCE_TIMEOUT_MS = 1500;
const MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "Shift"]);

/** A page can also have a direct shortcut if its pending-jump condition was removed. */
export function workspaceShortcutLabel(
  keybindings: Parameters<typeof shortcutLabelForCommand>[0],
  command: KeybindingCommand,
): string | null {
  const direct = shortcutLabelForCommand(keybindings, command);
  if (direct) return `Press ${direct} outside text fields`;
  const start = shortcutLabelForCommand(keybindings, "panther.go");
  const target = shortcutLabelForCommand(keybindings, command, {
    context: { workspaceJumpPending: true },
  });
  return start && target ? `Press ${start}, then ${target} outside text fields` : null;
}

/**
 * Gmail-style "g then letter" jumps between Workspace pages. T3 already binds mod+1…9 to thread
 * jumps on desktop, so these stay off modifier keys. "panther.go" arms the jump without consuming
 * its key; the next key resolves with `workspaceJumpPending`.
 */
export function registerWorkspaceShortcuts<Target extends { readonly command: KeybindingCommand }>(
  targets: ReadonlyArray<Target>,
  go: (target: Target) => void,
): () => void {
  let prefix: KeyboardEvent | null = null;
  let pending = false;
  const commands: CommandHandlers = {
    "panther.go": (event) => {
      prefix = event;
      return false;
    },
  };
  for (const target of targets) {
    commands[target.command] = (event) => {
      event.preventDefault();
      event.stopPropagation();
      go(target);
    };
  }
  return registerCommands(commands, {
    // Ahead of the pages' own single-key shortcuts, so "g m" never also switches Calendar to month.
    capture: true,
    when: (event) => {
      // Chat can consume the prefix for type-to-focus after capture and before its editor takes focus.
      pending =
        prefix !== null &&
        !prefix.defaultPrevented &&
        event.timeStamp - prefix.timeStamp < SEQUENCE_TIMEOUT_MS;
      if (!MODIFIER_KEYS.has(event.key)) prefix = null;
      return !event.repeat && !workspaceShortcutBlocked(event);
    },
    context: () => ({ workspaceJumpPending: pending }),
  });
}
