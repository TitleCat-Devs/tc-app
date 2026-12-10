import { cn } from "~/lib/utils";

import { usePausedUntil, usePresence } from "./slackPresence";

// Slack's marks on an avatar's corner: a filled dot when active, a ring when away. While
// notifications are paused the dot loses its top-right quarter and a "z" sits in that gap, in the
// same color. The surface color draws the outline that separates the mark from the avatar.
const SURFACES = {
  sidebar: {
    // The selected row's highlight, so the outline still reads as background there.
    fill: "fill-sidebar in-data-[active=true]:fill-sidebar-row-selected",
    stroke: "stroke-sidebar in-data-[active=true]:stroke-sidebar-row-selected",
    away: "text-sidebar-muted-foreground",
  },
  background: {
    fill: "fill-background",
    stroke: "stroke-background",
    away: "text-muted-foreground",
  },
} as const;

const PAUSED_DOT = "M5 7V3A4 4 0 1 0 9 7Z";
const PAUSED_Z = "M6 1.5h4L6 5.5h4";

/** A person's Slack presence and paused-notifications mark, over the corner of their avatar. */
export function SlackPresenceBadge({
  userId,
  surface,
}: {
  /** Undefined for apps and bots, which have neither. */
  readonly userId: string | undefined;
  readonly surface: keyof typeof SURFACES;
}) {
  const presence = usePresence(userId);
  const paused = usePausedUntil(userId);
  if (presence === undefined && !paused) return null;
  const active = presence === "active";
  const { fill, stroke, away } = SURFACES[surface];
  const label = [
    active ? "active" : presence === "away" ? "away" : null,
    paused ? "notifications paused" : null,
  ]
    .filter(Boolean)
    .join(", ");
  const mark = paused ? (
    <>
      <path d={PAUSED_DOT} className={cn(fill, stroke)} strokeWidth="3" strokeLinejoin="round" />
      <path
        d={PAUSED_Z}
        fill="none"
        className={stroke}
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d={PAUSED_DOT}
        className={active ? "fill-current" : fill}
        stroke="currentColor"
        strokeWidth={active ? 0 : 1.5}
        strokeLinejoin="round"
      />
      <path
        d={PAUSED_Z}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ) : (
    <>
      <circle cx="6" cy="6" r="4" className={cn(fill, stroke)} strokeWidth="3" />
      <circle
        cx="6"
        cy="6"
        r={active ? 4 : 3.25}
        className={active ? "fill-current" : fill}
        stroke="currentColor"
        strokeWidth={active ? 0 : 1.5}
      />
    </>
  );
  return (
    <span
      className={cn(
        "pointer-events-none absolute",
        paused ? "-end-1.25 -bottom-0.75 size-3" : "-end-1 -bottom-1 size-3",
        active ? "text-success" : away,
      )}
    >
      <svg viewBox="0 0 12 12" aria-hidden="true" className="size-full overflow-visible">
        {mark}
      </svg>
      <span className="sr-only">, {label}</span>
    </span>
  );
}
