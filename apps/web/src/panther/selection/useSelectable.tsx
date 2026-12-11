import { SquareCheckIcon, SquareDashedIcon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";

import { MenuItem, MenuShortcut } from "../../components/ui/menu";
import { cn, isMacPlatform } from "../../lib/utils";
import { type SelectableItem, toggleSelected, useIsSelected } from "./selectionStore";

// On a Mac, Control-click opens the context menu, so selecting takes Command there.
const isMac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);

export const SELECT_CLICK_LABEL = isMac ? "⌘ Click" : "Ctrl+Click";

/** A quiet highlight for selected rows, distinct from the bar that marks the open item. */
export const SELECTED_ROW_CLASS = "bg-primary/6 ring-1 ring-primary/40 ring-inset";

/**
 * Cmd/Ctrl-click anywhere on a row selects or deselects it instead of its usual action. `build`
 * runs only on that click, so rows don't pay for titles and content they may never need.
 */
export function useSelectable(key: string | null, build: () => SelectableItem | null) {
  const selected = useIsSelected(key);
  return {
    selected,
    onClickCapture: (event: MouseEvent) => {
      if (key === null || !(isMac ? event.metaKey : event.ctrlKey) || event.altKey) return;
      const item = build();
      if (item === null) return;
      event.preventDefault();
      event.stopPropagation();
      toggleSelected(item);
    },
  };
}

/** "Select for agent" in an item's own menu, for people who don't know the modifier click. */
export function SelectMenuItem({
  itemKey,
  build,
}: {
  readonly itemKey: string;
  readonly build: () => SelectableItem | null;
}) {
  const selected = useIsSelected(itemKey);
  return (
    <MenuItem
      onClick={() => {
        const item = build();
        if (item !== null) toggleSelected(item);
      }}
    >
      {selected ? <SquareCheckIcon /> : <SquareDashedIcon />}
      {selected ? "Deselect" : "Select for agent"}
      <MenuShortcut>{SELECT_CLICK_LABEL}</MenuShortcut>
    </MenuItem>
  );
}

/** A list row that Cmd/Ctrl-click selects, for lists whose rows are links or buttons. */
export function SelectableListItem({
  itemKey,
  build,
  className,
  children,
}: {
  readonly itemKey: string | null;
  readonly build: () => SelectableItem | null;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const selectable = useSelectable(itemKey, build);
  return (
    <li
      data-selected={selectable.selected ? "" : undefined}
      onClickCapture={selectable.onClickCapture}
      className={cn(className, selectable.selected && SELECTED_ROW_CLASS)}
    >
      {children}
    </li>
  );
}
