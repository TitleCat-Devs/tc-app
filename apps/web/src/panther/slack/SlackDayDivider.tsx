import { ChevronDownIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Calendar } from "~/components/ui/calendar";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { Popover, PopoverPopup } from "~/components/ui/popover";
import { cn } from "~/lib/utils";

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());

const daysAgo = (days: number) => {
  const today = startOfDay(new Date());
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() - days);
};

const monthAgo = () => {
  const today = startOfDay(new Date());
  return new Date(today.getFullYear(), today.getMonth() - 1, today.getDate());
};

const toTs = (date: Date) => String(Math.floor(date.getTime() / 1000));

const PRESETS = [
  { label: "Today", ts: () => toTs(daysAgo(0)) },
  { label: "Yesterday", ts: () => toTs(daysAgo(1)) },
  { label: "Last week", ts: () => toTs(daysAgo(7)) },
  { label: "Last month", ts: () => toTs(monthAgo()) },
  { label: "The very beginning", ts: () => "0" },
] as const;

const pillClassName =
  "relative flex h-7 items-center gap-1 rounded-full border bg-background px-3.5 font-semibold text-foreground text-xs";

/**
 * Slack's day divider: a centered pill on a rule. Stuck to the top of the pane it shows the pill
 * alone, and in a conversation it opens the "Jump to…" menu.
 */
export function SlackDayDivider({
  label,
  stuck,
  onJump,
}: {
  readonly label: string;
  readonly stuck: boolean;
  /** Jumps to the first message at or after a Slack ts ("0": the very beginning). */
  readonly onJump?: (oldest: string) => void;
}) {
  const pillRef = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState(false);
  return (
    <div className="relative flex h-10 items-center justify-center px-5">
      <div
        aria-hidden
        className={cn("absolute inset-x-5 top-1/2 h-px bg-border", stuck && "invisible")}
      />
      {onJump === undefined ? (
        <div role="separator" className={pillClassName}>
          {label}
        </div>
      ) : (
        <>
          <Menu>
            <MenuTrigger
              render={
                <button
                  ref={pillRef}
                  type="button"
                  aria-label={`${label}, jump to a date`}
                  className={cn(
                    pillClassName,
                    "cursor-pointer outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-accent",
                  )}
                />
              }
            >
              {label}
              <ChevronDownIcon className="size-3.5 text-muted-foreground" />
            </MenuTrigger>
            <MenuPopup align="center">
              <MenuGroup>
                <MenuGroupLabel>Jump to…</MenuGroupLabel>
                {PRESETS.map((preset) => (
                  <MenuItem key={preset.label} onClick={() => onJump(preset.ts())}>
                    {preset.label}
                  </MenuItem>
                ))}
              </MenuGroup>
              <MenuSeparator />
              <MenuItem onClick={() => setPicking(true)}>Jump to a specific date</MenuItem>
            </MenuPopup>
          </Menu>
          <Popover open={picking} onOpenChange={setPicking}>
            <PopoverPopup anchor={pillRef} align="center" aria-label="Jump to a specific date">
              <PastDatePicker
                onPick={(date) => {
                  setPicking(false);
                  onJump(toTs(startOfDay(date)));
                }}
              />
            </PopoverPopup>
          </Popover>
        </>
      )}
    </div>
  );
}

function PastDatePicker({ onPick }: { readonly onPick: (date: Date) => void }) {
  const [today] = useState(() => new Date());
  return (
    <Calendar
      mode="single"
      defaultMonth={today}
      disabled={{ after: today }}
      onSelect={(date) => {
        if (date) onPick(date);
      }}
    />
  );
}
