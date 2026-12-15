import {
  SegmentedControl as Control,
  SegmentedControlItem as Item,
} from "@ui-sdk/react/segmented-control";
import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";

export function SegmentedControl<T extends string>({
  className,
  ...props
}: ComponentProps<typeof Control<T>> & { readonly className?: string }) {
  return (
    <Control
      {...props}
      className={cn(
        "inline-flex max-w-full flex-wrap gap-0.5 rounded-lg bg-muted p-0.5",
        className,
      )}
    />
  );
}

export function SegmentedControlItem({
  className,
  ...props
}: ComponentProps<typeof Item> & { readonly className?: string }) {
  return (
    <Item
      {...props}
      className={cn(
        "inline-flex min-h-7 min-w-0 cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-muted-foreground outline-ring hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 data-checked:bg-background data-checked:text-foreground data-checked:shadow-xs data-checked:ring-1 data-checked:ring-inset data-checked:ring-border data-disabled:pointer-events-none data-disabled:opacity-50 pointer-coarse:min-h-11 [&_svg]:size-4",
        className,
      )}
    />
  );
}
