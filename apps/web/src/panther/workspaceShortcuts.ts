import type { KeybindingCommand } from "@t3tools/contracts";

import { shortcutLabelForCommand } from "../keybindings";
import { type CommandHandlers, registerCommands } from "../shortcuts/dispatcher";
import { overlayOwnsKeys } from "./pageShortcuts";

/** How long after "g" the second key still counts as part of the jump. */
const SEQUENCE_TIMEOUT_MS = 1500;
const MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "Shift"]);

/** "G then H", from the current bindings of the jump's two halves. */
export function workspaceShortcutLabel(
  keybindings: Parameters<typeof shortcutLabelForCommand>[0],
  command: KeybindingCommand,
): string | null {
  const start = shortcutLabelForCommand(keybindings, "panther.go");
  const target = shortcutLabelForCommand(keybindings, command, {
    context: { workspaceJumpPending: true },
  });
  return start && target ? `${start} then ${target}` : null;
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
  let armedAt: number | null = null;
  let pending = false;
  const commands: CommandHandlers = {
    "panther.go": (event) => {
      armedAt = event.timeStamp;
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
      // Every key but a modifier ends the jump, including keys the guard turns away.
      pending = armedAt !== null && event.timeStamp - armedAt < SEQUENCE_TIMEOUT_MS;
      if (!MODIFIER_KEYS.has(event.key)) armedAt = null;
      return !event.repeat && !overlayOwnsKeys(event);
    },
    context: () => ({ workspaceJumpPending: pending }),
  });
}
