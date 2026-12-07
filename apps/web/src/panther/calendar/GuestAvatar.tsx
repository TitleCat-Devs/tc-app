import { CheckIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import { usePerson } from "../people/peopleDirectory";
import type { ResponseStatus } from "./calendarApi";

const AVATAR_COLORS = [
  "#1e8e3e",
  "#d93025",
  "#1a73e8",
  "#e37400",
  "#9334e6",
  "#00897b",
  "#c5221f",
  "#5f6368",
  "#795548",
  "#3f51b5",
];

function avatarColor(key: string) {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

const BADGES = {
  accepted: { icon: <CheckIcon />, className: "bg-success text-white", label: "Going" },
  declined: { icon: <XIcon />, className: "bg-destructive text-white", label: "Not going" },
  tentative: { icon: "?", className: "bg-muted-foreground text-background", label: "Maybe" },
} as const;

/**
 * A guest's name as Google Calendar shows it: Google's own, then the TitleCat directory's
 * (Google often has none for colleagues), then the address.
 */
export function useGuestName(email: string, displayName: string | undefined) {
  const person = usePerson(email);
  return displayName || person?.name || email;
}

/** A guest's photo or coloured initial, with their answer as a small badge on the corner. */
export function GuestAvatar({
  name,
  email,
  response,
}: {
  readonly name: string;
  readonly email: string;
  readonly response?: ResponseStatus | undefined;
}) {
  const photo = usePerson(email)?.photo;
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const badge = response === undefined || response === "needsAction" ? null : BADGES[response];
  return (
    <span
      className="relative flex size-8 shrink-0 items-center justify-center rounded-full font-medium text-sm text-white uppercase"
      style={{ backgroundColor: avatarColor(email || name) }}
    >
      {photo && photo !== failedPhoto ? (
        <img
          src={photo}
          alt=""
          loading="lazy"
          onError={() => setFailedPhoto(photo)}
          className="size-full rounded-full bg-muted object-cover"
        />
      ) : (
        name.slice(0, 1)
      )}
      {badge === null ? null : (
        <span
          role="img"
          aria-label={badge.label}
          className={cn(
            "-end-1 -bottom-1 absolute flex size-4 items-center justify-center rounded-full font-bold text-3xs ring-2 ring-popover *:size-3",
            badge.className,
          )}
        >
          {badge.icon}
        </span>
      )}
    </span>
  );
}
