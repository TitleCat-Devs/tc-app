import type { GranolaNoteRow } from "@t3tools/contracts";
import { ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { cn } from "../../lib/utils";
import { useDebouncedValue } from "../../state/queries";
import { PANTHER_PAGE_CONTENT, PantherPage, TitlecatQueryView } from "../PantherPage";
import { usePageRefresh } from "../pageShortcuts";
import { usePantherLocation, usePantherNavigate } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { IconAction } from "../ui/IconAction";
import { SearchField } from "../ui/SearchField";
import { SegmentedControl, SegmentedControlItem } from "../ui/SegmentedControl";
import { orderAgendaNotes, useAgendaMeeting, type AgendaMeeting } from "./agendaNotes";
import {
  hasGranolaBridge,
  listNotes,
  meetingTime,
  type NotesQuery,
  useGranolaConnection,
  utcTime,
} from "./granola";
import { AddMeetingButton } from "./GranolaActions";
import { ConnectGranolaButton, openGranola } from "./GranolaAccountRow";
import {
  ActiveFilters,
  GranolaFilters,
  NO_FILTERS,
  notesQuery,
  type Filters,
} from "./GranolaFilters";
import { GranolaPages } from "./GranolaQuery";
import { GranolaReader, type MeetingSelection } from "./GranolaReader";
import { PassageMatches, SearchMatch } from "./GranolaSearch";

function groupMeetings(notes: readonly GranolaNoteRow[]) {
  const today = new Date();
  const todayKey = today.toDateString();
  const yesterdayKey = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - 1,
  ).toDateString();
  const groups: { day: string; label: string; rows: [GranolaNoteRow, ...GranolaNoteRow[]] }[] = [];
  for (const note of notes) {
    const date = new Date(note.meetingAt);
    const day = date.toDateString();
    const previous = groups.at(-1);
    if (previous?.day === day) {
      previous.rows.push(note);
      continue;
    }
    const label =
      day === todayKey
        ? "Today"
        : day === yesterdayKey
          ? "Yesterday"
          : Number.isNaN(date.getTime())
            ? "Undated"
            : date.toLocaleDateString(undefined, {
                weekday: "long",
                month: "short",
                day: "numeric",
                ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
              });
    groups.push({ day, label, rows: [note] });
  }
  return groups;
}

function MeetingRow({
  note,
  add,
  selected,
  query,
  show,
}: {
  readonly note: GranolaNoteRow;
  readonly add: ReturnType<typeof useAddItemsToThread>;
  readonly selected: boolean;
  readonly query: NotesQuery;
  readonly show: (selection: MeetingSelection) => void;
}) {
  const open = (at?: string) =>
    show({ id: note.id, tab: query.transcripts ? "transcript" : "summary", at });
  return (
    <li>
      <div className="-mx-2 flex items-center gap-1 rounded-md pe-2 hover:bg-accent/70 has-aria-current:bg-accent">
        <button
          type="button"
          aria-current={selected ? "true" : undefined}
          onClick={() => open(utcTime(note.passages[0]?.start))}
          className="grid min-h-12 min-w-0 flex-1 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 rounded-md px-2 py-2.5 text-start text-muted-foreground text-xs -outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring @xl/list:grid-cols-[minmax(0,1fr)_9rem_4rem] @xl/list:items-center"
        >
          <span
            dir="auto"
            className="line-clamp-2 wrap-anywhere font-medium text-foreground text-sm"
          >
            <SearchMatch text={note.title} term={query.search ?? ""} />
          </span>
          <span className="col-span-2 row-start-2 truncate @xl/list:col-span-1 @xl/list:row-start-auto">
            {note.owner}
          </span>
          <time className="text-end tabular-nums" dateTime={note.meetingAt}>
            {meetingTime(note.meetingAt)}
          </time>
        </button>
        <AddMeetingButton note={note} add={add} compact />
      </div>
      {note.passages.length > 0 && (
        <div className="pb-3">
          <PassageMatches passages={note.passages} term={query.search ?? ""} jump={open} />
        </div>
      )}
    </li>
  );
}

function Results({
  query,
  meeting,
  selectedId,
  show,
  reset,
}: {
  readonly query: NotesQuery;
  readonly meeting: AgendaMeeting;
  readonly selectedId: string | null;
  readonly show: (selection: MeetingSelection) => void;
  readonly reset: () => void;
}) {
  const add = useAddItemsToThread();
  const filtered = Object.keys(query).length > 1;
  return (
    <div className={cn(PANTHER_PAGE_CONTENT, "min-h-0 flex-1 overflow-y-auto pb-6")}>
      {query.transcripts && !query.search ? (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyTitle>Search transcripts</EmptyTitle>
            <EmptyDescription>Enter a phrase to jump to where someone said it.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <GranolaPages
          load={(cursor, signal) => listNotes({ ...query, ...(cursor ? { cursor } : {}) }, signal)}
        >
          {(pages, more) => {
            const notes = new Map(
              pages.flatMap((page) => page.notes.map((note) => [note.id, note] as const)),
            );
            return (
              <>
                {notes.size === 0 && !more ? (
                  <Empty size="compact">
                    <EmptyHeader>
                      <EmptyTitle>{filtered ? "No meetings found" : "No meetings yet"}</EmptyTitle>
                      <EmptyDescription>
                        {filtered
                          ? "Try different words or clear the filters."
                          : "Meetings appear once Granola has a summary. Check your key’s Personal notes access."}
                      </EmptyDescription>
                    </EmptyHeader>
                    {filtered ? (
                      <Button variant="outline" size="sm" onClick={reset}>
                        Clear search and filters
                      </Button>
                    ) : (
                      <ConnectGranolaButton compact replace />
                    )}
                  </Empty>
                ) : (
                  <ul aria-label="Meetings" className="space-y-5 pt-4">
                    {groupMeetings(orderAgendaNotes(Array.from(notes.values()), meeting)).map(
                      ({ label, rows }) => (
                        <li key={rows[0].id}>
                          <h3 className="mb-1 font-medium text-muted-foreground text-xs">
                            {label}
                          </h3>
                          <ul
                            aria-label={label}
                            className="divide-y divide-border/70 border-t border-border/70"
                          >
                            {rows.map((note) => (
                              <MeetingRow
                                key={note.id}
                                note={note}
                                add={add}
                                selected={note.id === selectedId}
                                query={query}
                                show={show}
                              />
                            ))}
                          </ul>
                        </li>
                      ),
                    )}
                  </ul>
                )}
                {pages.at(-1)?.incomplete && (
                  <p className="py-3 text-muted-foreground text-xs">
                    Granola stopped this search early. Narrow the date range to see more matches.
                  </p>
                )}
                {more}
              </>
            );
          }}
        </GranolaPages>
      )}
    </div>
  );
}

interface Seed {
  readonly agenda: string;
  readonly q: string;
  readonly participant: string;
  readonly mode: string;
}

function Library({ initial }: { readonly initial: Seed }) {
  const { searchParams } = usePantherLocation();
  const navigate = usePantherNavigate();
  const agenda = useAgendaMeeting(initial.agenda);
  const id = searchParams.get("note");
  const selectedTab = searchParams.get("tab");
  const tab = selectedTab === "transcript" || selectedTab === "personal" ? selectedTab : "summary";
  const at = utcTime(searchParams.get("at"));
  const [input, setInput] = useState(initial.q);
  const [transcripts, setTranscripts] = useState(initial.mode === "transcripts");
  const [filters, setFilters] = useState({
    ...NO_FILTERS,
    participant: initial.participant,
    after: agenda?.after ?? "",
    before: agenda?.before ?? "",
  });
  const meeting =
    agenda && filters.after === agenda.after && filters.before === agenda.before ? agenda : null;
  const [refresh, setRefresh] = useState(0);
  const refreshMeetings = () => setRefresh((n) => n + 1);
  usePageRefresh(refreshMeetings);
  const debounced = useDebouncedValue(input.trim(), 350);
  const search = input.trim() ? debounced : "";
  const query = notesQuery(search, transcripts, filters);
  const activeFilters = transcripts ? { ...filters, space: null, folder: null } : filters;
  const filter = (next: Filters) => {
    setFilters(transcripts ? { ...next, space: filters.space, folder: filters.folder } : next);
  };

  const show = (selection?: MeetingSelection) => {
    void navigate({
      to: "/granola",
      search: {
        ...initial,
        note: selection?.id,
        tab: selection && selection.tab !== "summary" ? selection.tab : undefined,
        at: selection?.at,
      },
    });
  };
  const reset = () => {
    setInput("");
    setFilters(NO_FILTERS);
    setTranscripts(false);
    if (initial.agenda) void navigate({ to: "/granola", replace: true });
  };
  return (
    <div className="@container/library flex min-h-0 min-w-0 flex-1">
      <section
        aria-label="Granola meetings"
        className={`@container/list min-h-0 min-w-0 flex-col ${
          id
            ? "hidden @3xl/library:flex @3xl/library:w-80 @3xl/library:shrink-0 @3xl/library:border-r @5xl/library:w-96"
            : "flex w-full"
        }`}
      >
        <header
          className={cn(
            PANTHER_PAGE_CONTENT,
            "flex shrink-0 flex-col gap-2 pt-3 pb-1 @xl/list:pt-5",
          )}
        >
          <h2 className="sr-only">Meetings</h2>
          <div className="flex flex-wrap items-center gap-1">
            <div className="min-w-0 basis-full pb-1 @xl/list:me-2 @xl/list:flex-1 @xl/list:pb-0">
              <SearchField
                label="Search Granola"
                placeholder={transcripts ? "Search transcripts" : "Search meetings"}
                clearLabel="Clear search text"
                value={input}
                onValueChange={setInput}
                maxLength={transcripts ? 100 : 200}
              />
            </div>
            <SegmentedControl
              aria-label="Search in"
              className="me-auto"
              value={transcripts ? "transcripts" : "notes"}
              onValueChange={(next) => setTranscripts(next === "transcripts")}
            >
              <SegmentedControlItem value="notes">Notes</SegmentedControlItem>
              <SegmentedControlItem value="transcripts">Transcripts</SegmentedControlItem>
            </SegmentedControl>
            <GranolaFilters value={activeFilters} transcripts={transcripts} onChange={filter} />
            <IconAction label="Refresh meetings" onClick={refreshMeetings}>
              <RefreshIcon />
            </IconAction>
          </div>
          {meeting ? (
            <div className="flex w-full min-w-0 items-center gap-2">
              <div className="min-w-0 flex-1 text-xs">
                <p className="line-clamp-2 wrap-anywhere font-medium">{meeting.title}</p>
                <p className="text-muted-foreground">
                  {meetingTime(meeting.start.toISOString(), true)} · Closest matches first
                </p>
              </div>
              <Button size="xs" variant="ghost-muted" onClick={reset}>
                Show all meetings
              </Button>
            </div>
          ) : null}
          <ActiveFilters
            value={meeting ? { ...activeFilters, after: "", before: "" } : activeFilters}
            onChange={(next) =>
              filter(meeting ? { ...next, after: meeting.after, before: meeting.before } : next)
            }
          />
          {transcripts && (filters.space || filters.folder) && (
            <span className="text-muted-foreground text-xs">
              Transcript search covers all folders and spaces.
            </span>
          )}
        </header>
        {transcripts && search.length > 100 ? (
          <p
            role="alert"
            className={cn(PANTHER_PAGE_CONTENT, "py-4 text-muted-foreground text-sm")}
          >
            Use up to 100 characters to search transcripts.
          </p>
        ) : (
          <Results
            key={`${refresh}:${JSON.stringify(query)}`}
            query={query}
            meeting={meeting}
            selectedId={id}
            show={show}
            reset={reset}
          />
        )}
      </section>
      {id && <GranolaReader key={`${refresh}:${id}`} selection={{ id, tab, at }} show={show} />}
    </div>
  );
}

function ConnectedLibrary() {
  const status = useGranolaConnection();
  usePageRefresh(
    status.status === "error" || (status.status === "ready" && (!status.data || status.rejected))
      ? status.reload
      : null,
  );
  const { searchParams } = usePantherLocation();
  const initial = {
    agenda: searchParams.get("agenda")?.slice(0, 36) ?? "",
    q: searchParams.get("q")?.slice(0, 200) ?? "",
    participant: searchParams.get("participant")?.slice(0, 200) ?? "",
    mode: searchParams.get("mode") === "transcripts" ? "transcripts" : "",
  };
  if (status.status === "error") {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyTitle>Couldn’t open Granola</EmptyTitle>
          <EmptyDescription>{status.message}</EmptyDescription>
        </EmptyHeader>
        <Button size="sm" variant="outline" onClick={status.reload}>
          Retry
        </Button>
      </Empty>
    );
  }
  return (
    <TitlecatQueryView state={status}>
      {(connected) =>
        connected && status.rejected ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>Reconnect to Granola</EmptyTitle>
              <EmptyDescription>
                Granola rejected the saved key. Replace it to read your meetings again.
              </EmptyDescription>
            </EmptyHeader>
            <ConnectGranolaButton replace />
          </Empty>
        ) : connected ? (
          <Library key={`${status.generation}:${JSON.stringify(initial)}`} initial={initial} />
        ) : (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>Your Granola meetings</EmptyTitle>
              <EmptyDescription>
                Search notes and transcripts, then add a meeting to your thread.
              </EmptyDescription>
            </EmptyHeader>
            <ConnectGranolaButton />
          </Empty>
        )
      }
    </TitlecatQueryView>
  );
}

export function GranolaPage() {
  return (
    <PantherPage title="Granola">
      {!hasGranolaBridge() ? (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyTitle>Granola meetings</EmptyTitle>
            <EmptyDescription>
              Use Panther for Mac to search notes and add transcripts to a thread.
            </EmptyDescription>
          </EmptyHeader>
          <Button size="sm" variant="outline" onClick={() => openGranola()}>
            Open Granola <ArrowUpRightIcon />
          </Button>
        </Empty>
      ) : (
        <ConnectedLibrary />
      )}
    </PantherPage>
  );
}
