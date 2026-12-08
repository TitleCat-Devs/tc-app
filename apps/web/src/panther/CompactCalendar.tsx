import type { ComponentProps } from "react";

import { Calendar } from "../components/ui/calendar";

/** The shared Calendar for sidebars and popovers: fills its container with cells of at most 2rem. */
export function CompactCalendar(props: ComponentProps<typeof Calendar>) {
  return (
    <Calendar
      className="@container w-full [--cell-size:min(--spacing(8),100cqw/7)] sm:[--cell-size:min(--spacing(8),100cqw/7)]"
      // Panther leaves components/ui untouched (PANTHER.md), so its compact size lives here.
      /* oxlint-disable shadcn/no-restyle */
      classNames={{
        day_button: "text-xs sm:text-xs",
        caption_label: "text-sm sm:text-sm",
        month_caption: "mb-0",
      }}
      /* oxlint-enable shadcn/no-restyle */
      {...props}
    />
  );
}
