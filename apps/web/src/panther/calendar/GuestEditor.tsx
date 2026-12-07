import { UserRoundIcon, UserRoundXIcon, XIcon } from "lucide-react";

import { Checkbox } from "~/components/ui/checkbox";
import { Label } from "~/components/ui/label";

import { AttendeeInput } from "./AttendeeInput";
import { GuestAvatar, useGuestName } from "./GuestAvatar";
import { IconAction } from "./IconAction";
import type { EventDraft } from "./eventForm";

type Guest = EventDraft["attendees"][number];

function GuestItem({
  guest,
  onChange,
}: {
  readonly guest: Guest;
  readonly onChange: (change: Partial<Guest> | null) => void;
}) {
  const name = useGuestName(guest.email, guest.original?.displayName);
  const role = guest.original?.organizer ? "Organizer" : guest.optional ? "Optional" : null;
  const subline = [role, name === guest.email ? null : guest.email]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <li className="group/guest flex items-center gap-3 py-1 text-sm">
      <GuestAvatar name={name} email={guest.email} response={guest.original?.responseStatus} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{name}</span>
        {subline === "" ? null : (
          <span className="truncate text-muted-foreground text-xs">{subline}</span>
        )}
      </span>
      <span className="flex opacity-0 transition-opacity group-focus-within/guest:opacity-100 group-hover/guest:opacity-100">
        <IconAction
          label={guest.optional ? "Mark required" : "Mark optional"}
          onClick={() => onChange({ optional: !guest.optional })}
        >
          {guest.optional ? <UserRoundIcon /> : <UserRoundXIcon />}
        </IconAction>
        <IconAction label={`Remove ${name}`} onClick={() => onChange(null)}>
          <XIcon />
        </IconAction>
      </span>
    </li>
  );
}

/** Adds, removes and marks guests optional. */
export function GuestEditor({
  draft,
  onChange,
  autoFocus,
}: {
  readonly draft: EventDraft;
  readonly onChange: (changes: Partial<EventDraft>) => void;
  readonly autoFocus?: boolean;
}) {
  const update = (email: string, change: Partial<Guest> | null) =>
    onChange({
      attendees: draft.attendees.flatMap((guest) =>
        guest.email !== email ? [guest] : change === null ? [] : [{ ...guest, ...change }],
      ),
    });
  const guests = draft.attendees.toSorted(
    (a, b) => Number(b.original?.organizer === true) - Number(a.original?.organizer === true),
  );
  return (
    <div className="flex flex-col gap-2">
      <AttendeeInput
        autoFocus={autoFocus}
        existing={draft.attendees.map((guest) => guest.email)}
        onAdd={(email) => onChange({ attendees: [...draft.attendees, { email, optional: false }] })}
      />
      {guests.length > 0 ? (
        <ul className="flex flex-col">
          {guests.map((guest) => (
            <GuestItem
              key={guest.email}
              guest={guest}
              onChange={(change) => update(guest.email, change)}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const PERMISSIONS = [
  ["guestsCanModify", "Modify event"],
  ["guestsCanInviteOthers", "Invite others"],
  ["guestsCanSeeOtherGuests", "See guest list"],
] as const;

export function GuestPermissions({
  draft,
  onChange,
}: {
  readonly draft: EventDraft;
  readonly onChange: (changes: Partial<EventDraft>) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-2.5">
      <legend className="mb-2.5 font-medium text-sm">Guest permissions</legend>
      {PERMISSIONS.map(([field, label]) => (
        <Label key={field}>
          <Checkbox
            checked={draft[field]}
            onCheckedChange={(checked) => onChange({ [field]: checked })}
          />
          {label}
        </Label>
      ))}
    </fieldset>
  );
}
