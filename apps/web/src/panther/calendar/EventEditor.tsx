import {
  AlignLeftIcon,
  BellIcon,
  BriefcaseIcon,
  CalendarIcon,
  MapPinIcon,
  XIcon,
} from "lucide-react";
import { type FormEvent, useEffect, useEffectEvent, useRef, useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";

import { AvailabilityFields, CalendarChoice, ReminderEditor } from "./EventOptionFields";
import { FormRow } from "./FormRow";
import { GuestEditor, GuestPermissions } from "./GuestEditor";
import { IconAction } from "./IconAction";
import { MeetRow } from "./MeetRow";
import { WhenFields } from "./WhenFields";
import type { CalendarListEntry, EventReminder } from "./calendarApi";
import { showError } from "./calendarStore";
import { type EventDraft, draftError, draftPatch } from "./eventForm";
import { errorMessage } from "../errorMessage";

export interface EditorSession {
  readonly id: number;
  readonly initial: EventDraft;
  /** The saved event's form, to save only what changed; null for a new event. */
  readonly original: EventDraft | null;
  readonly loading: boolean;
  readonly canChangeCalendar: boolean;
  readonly defaultReminders: readonly EventReminder[];
  readonly meetLink: string | null;
  /** Adds Google Meet to the saved event at once and resolves to the new link; absent when the
   * link can only come with the save (new events and recurring ones). */
  readonly addMeet?: () => Promise<string | null>;
}

function SectionTab({ children }: { readonly children: string }) {
  return (
    <div className="mb-4 border-b">
      <span className="-mb-px inline-block border-primary border-b-2 px-1 pb-2 font-medium text-primary text-sm">
        {children}
      </span>
    </div>
  );
}

/**
 * The full event editor, shown in place of the calendar grid as Google Calendar does: title and
 * time on top, event details on the left and guests on the right.
 */
export function EventEditor({
  session,
  calendars,
  displayTimeZone,
  onCancel,
  onSave,
}: {
  readonly session: EditorSession;
  readonly calendars: readonly CalendarListEntry[];
  readonly displayTimeZone: string;
  readonly onCancel: () => void;
  /** `original` is the saved event as it now stands, after any change already sent. */
  readonly onSave: (draft: EventDraft, original: EventDraft | null) => void;
}) {
  const [draft, setDraft] = useState(session.initial);
  const [original, setOriginal] = useState(session.original);
  const [meetLink, setMeetLink] = useState(session.meetLink);
  const [addingMeet, setAddingMeet] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const update = (changes: Partial<EventDraft>) =>
    setDraft((current) => ({ ...current, ...changes }));
  const dirty =
    original === null
      ? JSON.stringify(draft) !== JSON.stringify(session.initial)
      : Object.keys(draftPatch(original, draft)).length > 0 || original.meet !== draft.meet;

  const close = () => (dirty ? setConfirmDiscard(true) : onCancel());

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (draftError(draft) !== null || session.loading) return;
    if (original !== null && !dirty) onCancel();
    else onSave(draft, original);
  };

  const addMeet = () => {
    if (session.addMeet === undefined || meetLink !== null) {
      update({ meet: true });
      return;
    }
    setAddingMeet(true);
    session.addMeet().then(
      (link) => {
        setAddingMeet(false);
        if (link === null) return;
        setMeetLink(link);
        setOriginal((saved) => (saved === null ? saved : { ...saved, meet: true }));
        update({ meet: true });
      },
      (error: unknown) => {
        setAddingMeet(false);
        showError("Couldn't add Google Meet", errorMessage(error));
      },
    );
  };

  const formRef = useRef<HTMLFormElement>(null);
  const onWindowKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || confirmDiscard) return;
    // Focus in a Select or menu popup (portalled outside the form) leaves Escape to that popup.
    const focused = document.activeElement;
    if (focused !== document.body && !formRef.current?.contains(focused)) return;
    event.preventDefault();
    close();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape closes the editor even when focus has left a removed control for the body
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => onWindowKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <form
      ref={formRef}
      onSubmit={submit}
      className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-4 sm:px-6">
        <div className="flex items-center gap-3">
          <IconAction label="Close" onClick={close}>
            <XIcon />
          </IconAction>
          <input
            autoFocus
            aria-label="Title"
            placeholder="Add title"
            value={draft.summary}
            onChange={(event) => update({ summary: event.currentTarget.value })}
            className="min-w-0 flex-1 border-input border-b bg-transparent pb-1 text-2xl outline-none placeholder:text-muted-foreground focus:border-primary"
          />
          <Button type="submit" disabled={session.loading}>
            Save
          </Button>
        </div>
        <div className="ps-11">
          {session.loading ? (
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
              <Spinner /> Loading the series…
            </div>
          ) : (
            <WhenFields
              draft={draft}
              onChange={update}
              onReplace={setDraft}
              displayTimeZone={displayTimeZone}
              showError={submitted}
            />
          )}
        </div>

        <div className="mt-2 grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <section className="flex flex-col gap-3">
            <div className="ps-9">
              <SectionTab>Event details</SectionTab>
            </div>
            <MeetRow
              meet={draft.meet}
              link={meetLink}
              adding={addingMeet}
              onAdd={addMeet}
              onRemove={() => update({ meet: false })}
            />
            <FormRow icon={<MapPinIcon />}>
              <Input
                placeholder="Add location"
                aria-label="Location"
                value={draft.location}
                onChange={(event) => update({ location: event.currentTarget.value })}
              />
            </FormRow>
            <FormRow icon={<BellIcon />}>
              <ReminderEditor
                draft={draft}
                defaults={session.defaultReminders}
                onReplace={setDraft}
              />
            </FormRow>
            <FormRow icon={<CalendarIcon />}>
              <CalendarChoice
                draft={draft}
                calendars={calendars}
                disabled={!session.canChangeCalendar}
                onChange={update}
              />
            </FormRow>
            <FormRow icon={<BriefcaseIcon />}>
              <AvailabilityFields draft={draft} onChange={update} />
            </FormRow>
            <FormRow icon={<AlignLeftIcon />}>
              <Textarea
                rows={8}
                placeholder="Add description"
                aria-label="Description"
                value={draft.description}
                onChange={(event) => update({ description: event.currentTarget.value })}
              />
            </FormRow>
          </section>

          <section className="flex flex-col gap-6">
            <div>
              <SectionTab>Guests</SectionTab>
              <GuestEditor draft={draft} onChange={update} />
            </div>
            <GuestPermissions draft={draft} onChange={update} />
          </section>
        </div>
      </div>

      <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Keep editing</AlertDialogClose>
            <Button variant="destructive" onClick={onCancel}>
              Discard
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </form>
  );
}
