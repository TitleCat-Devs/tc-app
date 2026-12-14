import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@t3tools/contracts";

import type { RightPanelTabsProps } from "~/components/RightPanelTabs";
import { Kbd } from "~/components/ui/kbd";
import { resolveShortcutCommand, shortcutLabelForCommand } from "~/keybindings";
import { workspaceShortcutBlocked } from "../pageShortcuts";

export function panelShortcut(event: KeyboardEvent, props: RightPanelTabsProps) {
  const command = resolveShortcutCommand(event, props.keybindings, {
    matchCommand: (candidate) =>
      candidate === "rightPanel.new" ||
      candidate === "panther.panel.nextTab" ||
      candidate === "panther.panel.previousTab",
    readContext: () => ({ ...props.getShortcutContext(), rightPanelOpen: true }),
  });
  return handlePanelTabShortcut(event, command, props) ? null : command;
}

function handlePanelTabShortcut(
  event: KeyboardEvent,
  command: KeybindingCommand | null,
  { surfaces, activeSurfaceId, onActivate, getShortcutContext, keybindings }: RightPanelTabsProps,
): boolean {
  if (surfaces.length < 2 || event.keyCode === 229) return false;
  // T3 focuses the prompt on thread entry. Only yield line selection when there is
  // literally nothing to select, including chips, whitespace or an extra line.
  const emptyPrompt =
    (event.metaKey || event.ctrlKey) &&
    event.shiftKey &&
    (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
    event.target instanceof HTMLElement &&
    event.target === document.activeElement &&
    event.target.textContent === "" &&
    event.target.matches('[data-testid="composer-editor"]:has(> p:only-child > br:only-child)');
  const action =
    command ??
    (emptyPrompt
      ? resolveShortcutCommand(event, keybindings, {
          context: { ...getShortcutContext(), rightPanelOpen: true, editableFocus: false },
        })
      : null);
  if (action !== "panther.panel.previousTab" && action !== "panther.panel.nextTab") return false;
  if (workspaceShortcutBlocked(event, emptyPrompt)) return false;
  if (event.shiftKey && document.getSelection()?.isCollapsed === false) return false;
  const index = surfaces.findIndex((surface) => surface.id === activeSurfaceId);
  if (index < 0) return false;
  const step = action === "panther.panel.previousTab" ? -1 : 1;
  const next = surfaces[(index + step + surfaces.length) % surfaces.length];
  if (!next) return false;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) onActivate(next);
  return true;
}

export function PanelTabShortcutHints({ keybindings }: { keybindings: ResolvedKeybindingsConfig }) {
  const options = { context: { rightPanelOpen: true } };
  const previous = shortcutLabelForCommand(keybindings, "panther.panel.previousTab", options);
  const next = shortcutLabelForCommand(keybindings, "panther.panel.nextTab", options);
  if (!previous && !next) return null;
  return (
    <span className="mt-1 grid grid-cols-[auto_auto] items-center gap-x-3 gap-y-1 text-muted-foreground">
      {previous ? (
        <>
          <span>Previous tab</span>
          <Kbd>{previous}</Kbd>
        </>
      ) : null}
      {next ? (
        <>
          <span>Next tab</span>
          <Kbd>{next}</Kbd>
        </>
      ) : null}
    </span>
  );
}
