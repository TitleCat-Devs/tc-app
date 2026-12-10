import { cn } from "~/lib/utils";

import { usePausedUntil, usePresence } from "./slackPresence";

// Slack's own presence glyphs (20×20): a dot when active, a ring when away, and while
// notifications are paused the same with a "z" cut into the top-right.
const Z =
  "M15.433 3.94a.75.75 0 0 0-.683-.44h-3.5a.75.75 0 0 0 0 1.5h1.847l-2.411 2.756A.75.75 0 0 0 11.25 9h3.5a.75.75 0 0 0 0-1.5h-1.847l2.412-2.756a.75.75 0 0 0 .118-.804";
const GLYPHS = {
  active: "M14.5 10a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0",
  away: "M10 14.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9m0-1.5a3 3 0 1 1 0-6 3 3 0 0 1 0 6",
  activePaused: `${Z}M9.557 6.768C10.18 6.055 10 5.5 9.406 5.54a4.5 4.5 0 1 0 5.067 4.96H11.25a2.25 2.25 0 0 1-1.693-3.73`,
  awayPaused: `${Z}M7 10a3 3 0 0 1 3-3V5.5a4.5 4.5 0 1 0 4.5 4.5H13a3 3 0 1 1-6 0`,
} as const;

// The surface behind the avatar backs the dot (a ring's middle included) and outlines the "z",
// separating the glyph from the photo.
const SURFACES = {
  // The selected row's highlight, so the outline still reads as background there.
  sidebar: {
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
  const glyph = GLYPHS[`${active ? "active" : "away"}${paused ? "Paused" : ""}`];
  const label = [
    active ? "Active" : presence === "away" ? "Away" : null,
    paused ? "notifications snoozed" : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <svg
      viewBox="0 0 20 20"
      role="img"
      aria-label={label}
      className={cn(
        "pointer-events-none absolute -end-1.75 -bottom-1.75 size-4.5 overflow-visible",
        active ? "text-success" : SURFACES[surface].away,
      )}
    >
      <circle cx="10" cy="10" r="6" className={SURFACES[surface].fill} />
      {paused ? (
        <path
          d={Z}
          fill="none"
          className={SURFACES[surface].stroke}
          strokeWidth="3"
          strokeLinejoin="round"
        />
      ) : null}
      <path d={glyph} fill="currentColor" fillRule="evenodd" clipRule="evenodd" />
    </svg>
  );
}
