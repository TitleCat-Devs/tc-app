import type { CSSProperties, ComponentProps } from "react";

import { cn } from "~/lib/utils";

import { calendarEntryItem, calendarEntryKey } from "../selection/items";
import { useSelectable } from "../selection/useSelectable";
import type { CalendarEntry } from "./calendarEvents";

/** Dark or white text, whichever reads better on `color` (a `#rrggbb` calendar colour). */
export function textOn(color: string) {
  const match = /^#([0-9a-f]{6})$/i.exec(color);
  if (match === null) return "#fff";
  const value = Number.parseInt(match[1]!, 16);
  const channel = (shift: number) => {
    const c = ((value >> shift) & 255) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
  return luminance > 0.36 ? "#1f1f1f" : "#fff";
}

/**
 * One event block or bar, as Google Calendar draws it: filled with its colour once accepted,
 * outlined while an invitation waits for a response, striped when maybe, and a faded outline once
 * declined. Layout (position, size) comes from the parent through `className` and `style`.
 */
export function EventChip({
  entry,
  className,
  style,
  children,
  ...props
}: ComponentProps<"button"> & { readonly entry: CalendarEntry }) {
  const selectable = useSelectable(entry.freeBusy ? null : calendarEntryKey(entry), () =>
    calendarEntryItem(entry),
  );
  const response = entry.selfResponse;
  const outlined = response === "needsAction" || response === "declined";
  const fill: CSSProperties = outlined
    ? {}
    : response === "tentative"
      ? {
          color: textOn(entry.color),
          backgroundImage:
            "repeating-linear-gradient(-45deg, var(--event-color) 0 6px, color-mix(in oklab, var(--event-color) 70%, var(--background)) 6px 12px)",
        }
      : { color: textOn(entry.color), backgroundColor: "var(--event-color)" };
  return (
    <button
      type="button"
      data-entry-key={entry.key}
      data-selected={selectable.selected ? "" : undefined}
      onClickCapture={selectable.onClickCapture}
      className={cn(
        "relative flex min-w-0 cursor-pointer select-none overflow-hidden rounded-md border text-start text-xs outline-none transition-shadow hover:shadow-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        outlined
          ? "border-(--event-color) bg-background text-foreground"
          : "border-background dark:border-transparent",
        response === "declined" && "text-muted-foreground line-through opacity-70",
        entry.key.includes("\u0000optimistic-") && "opacity-70",
        selectable.selected && "ring-2 ring-primary ring-offset-1 ring-offset-background",
        className,
      )}
      style={{ "--event-color": entry.color, ...fill, ...style } as CSSProperties}
      {...props}
    >
      {children}
    </button>
  );
}

export function eventTitle(entry: CalendarEntry) {
  return entry.event.summary?.trim() || (entry.freeBusy ? "Busy" : "(No title)");
}
