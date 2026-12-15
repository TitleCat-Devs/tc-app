import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

const row = "flex min-w-0 items-center rounded-md text-sm has-[a[href]]:hover:bg-accent/60";
const target =
  "flex min-w-0 flex-1 items-center gap-2.5 rounded-md outline-ring focus-visible:-outline-offset-2 focus-visible:outline-2";

// A single link owns its hit area. When there are sibling actions, the row owns both gutters.
export const LIST_ROW_LINK = cn(target, "group min-h-14 px-2 py-2.5 text-sm hover:bg-accent/60");
export const LIST_ROW_TARGET = cn(target, "min-h-10");

export function ActionRow({
  as: Element = "div",
  busy,
  inset,
  children,
}: {
  readonly as?: "li" | "div";
  readonly busy?: boolean;
  readonly inset?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Element
      data-slot="panther-action-row"
      aria-busy={busy}
      className={cn(
        row,
        "@container/row gap-1 p-2 pointer-coarse:gap-3",
        inset && "mx-2 mb-3 bg-muted/60 px-3",
      )}
    >
      {children}
    </Element>
  );
}
