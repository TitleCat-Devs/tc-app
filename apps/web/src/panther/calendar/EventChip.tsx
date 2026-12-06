import type { CSSProperties, ComponentProps } from "react";

import { cn } from "~/lib/utils";

import type { CalendarEntry } from "./calendarEvents";

/**
 * One event block or bar: a tint of its calendar colour once accepted, an outline while an
 * invitation waits for a response, and a struck-through outline once declined. Layout (position,
 * size) comes from the parent through `className` and `style`. Light mode darkens the edge because
 * Google's pastel calendar colours barely show against white.
 */
export function EventChip({
  entry,
  className,
  style,
  children,
  ...props
}: ComponentProps<"button"> & { readonly entry: CalendarEntry }) {
  const response = entry.selfResponse;
  const outlined = response === "needsAction" || response === "declined";
  return (
    <button
      type="button"
      data-entry-key={entry.key}
      className={cn(
        "group/chip relative isolate flex min-w-0 cursor-pointer select-none overflow-hidden rounded-md border border-s-3 bg-background text-start text-foreground text-xs outline-none transition-shadow [--event-edge:color-mix(in_oklab,var(--event-color)_70%,black)] hover:shadow-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:[--event-edge:var(--event-color)]",
        outlined ? "border-(--event-edge)" : "border-transparent border-s-(--event-edge)",
        response === "tentative" && "border-dashed",
        response === "declined" && "text-muted-foreground line-through",
        entry.key.includes("\u0000optimistic-") && "opacity-70",
        className,
      )}
      style={{ "--event-color": entry.color, ...style } as CSSProperties}
      {...props}
    >
      {outlined ? null : (
        <span
          aria-hidden
          className="-z-10 pointer-events-none absolute inset-0 bg-(--event-color) opacity-25 transition-opacity group-hover/chip:opacity-35 dark:opacity-30 dark:group-hover/chip:opacity-40"
        />
      )}
      {children}
    </button>
  );
}

export function eventTitle(entry: CalendarEntry) {
  return entry.event.summary?.trim() || (entry.freeBusy ? "Busy" : "(No title)");
}
