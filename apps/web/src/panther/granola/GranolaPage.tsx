import type { GranolaNoteRow } from "@t3tools/contracts";
import {
  ArrowUpRightIcon,
  AudioLinesIcon,
  NotebookPenIcon,
  RotateCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { useDebouncedValue } from "../../state/queries";
import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { usePantherLocation, usePantherNavigate } from "../panel/pantherRouter";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { orderAgendaNotes, useAgendaMeeting, type AgendaMeeting } from "./agendaNotes";
import {
  hasGranolaBridge,
  listNotes,
  meetingTime,
  type NotesQuery,
  useGranolaConnection,
  utcTime,
} from "./granola";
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

function MeetingRow({
  note,
  selected,
  transcripts,
  show,
}: {
  readonly note: GranolaNoteRow;
  readonly selected: boolean;
  readonly transcripts: boolean;
  readonly show: (selection: MeetingSelection) => void;
}) {
  const open = (at?: string) =>
    show({ id: note.id, tab: transcripts ? "transcript" : "summary", at });
  return (
    <li className={selected ? "bg-accent" : "hover:bg-accent/50"}>
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={() => open(utcTime(note.passages[0]?.start))}
        className="flex w-full min-w-0 flex-col gap-1 px-4 py-3 text-left -outline-offset-2 @xl/list:flex-row @xl/list:items-baseline @xl/list:gap-4"
      >
        <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere font-medium text-sm">
          {note.title}
        </span>
        <span className="flex w-full min-w-0 items-center gap-2 text-muted-foreground text-xs @xl/list:w-auto @xl/list:gap-4">
          <span className="min-w-0 flex-1 truncate @xl/list:max-w-36">{note.owner}</span>
          <time className="shrink-0 tabular-nums" dateTime={note.meetingAt}>
            {meetingTime(note.meetingAt, true)}
          </time>
        </span>
      </button>
      {note.passages.length > 0 && (
        <div className="flex flex-col gap-1 px-3 pb-3">
          {note.passages.map((passage) => (
            <button
              type="button"
              key={`${passage.start}:${passage.text}`}
              onClick={() => open(utcTime(passage.start))}
              className="rounded px-1 py-1 text-left text-muted-foreground text-xs leading-relaxed hover:bg-muted hover:text-foreground"
            >
              {passage.start && (
                <span className="mr-2 font-medium text-foreground tabular-nums">
                  {meetingTime(passage.start)}
                </span>
              )}
              “{passage.text}”
            </button>
          ))}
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
  const filtered = Object.keys(query).length > 1;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {query.transcripts && !query.search ? (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyTitle>Find a conversation</EmptyTitle>
            <EmptyDescription>
              Search for words spoken in your meetings to jump to a passage.
            </EmptyDescription>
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
                          ? "Try a different search. Recent meetings can take a little time to appear."
                          : "Granola lists meetings once a summary is ready. Check that your key has Personal notes access."}
                      </EmptyDescription>
                    </EmptyHeader>
                    {filtered ? (
                      <Button variant="outline" size="sm" onClick={reset}>
                        Clear search
                      </Button>
                    ) : (
                      <ConnectGranolaButton compact replace />
                    )}
                  </Empty>
                ) : (
                  <ul aria-label="Meetings" className="divide-y divide-border/70">
                    {orderAgendaNotes(Array.from(notes.values()), meeting).map((note) => (
                      <MeetingRow
                        key={note.id}
                        note={note}
                        selected={note.id === selectedId}
                        transcripts={!!query.transcripts}
                        show={show}
                      />
                    ))}
                  </ul>
                )}
                {pages.at(-1)?.incomplete && (
                  <p className="px-4 py-3 text-muted-foreground text-xs">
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
  const search = useDebouncedValue(input.trim(), 350);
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
            : "mx-auto flex w-full max-w-4xl"
        }`}
      >
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b p-3">
          <InputGroup className="min-w-40 flex-1 basis-full @2xl/list:basis-auto">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              aria-label="Search Granola"
              placeholder={
                transcripts ? "Search spoken words" : "Search meeting titles and summaries"
              }
              value={input}
              maxLength={transcripts ? 100 : 200}
              autoComplete="off"
              onChange={(event) => setInput(event.target.value)}
            />
            {input && (
              <InputGroupAddon align="inline-end">
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Clear search text"
                  onClick={() => setInput("")}
                >
                  <XIcon />
                </Button>
              </InputGroupAddon>
            )}
          </InputGroup>
          <ToggleGroup
            aria-label="Search in"
            value={[transcripts ? "transcripts" : "notes"]}
            onValueChange={([next]) => {
              if (!next) return;
              setTranscripts(next === "transcripts");
            }}
          >
            <Toggle value="notes">
              <NotebookPenIcon />
              Notes
            </Toggle>
            <Toggle value="transcripts">
              <AudioLinesIcon />
              Transcripts
            </Toggle>
          </ToggleGroup>
          <div className="ml-auto flex items-center gap-0.5">
            <GranolaFilters value={activeFilters} transcripts={transcripts} onChange={filter} />
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Refresh meetings"
              onClick={() => setRefresh((n) => n + 1)}
            >
              <RotateCwIcon />
            </Button>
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
        </div>
        {transcripts && search.length > 100 ? (
          <p role="alert" className="p-4 text-muted-foreground text-sm">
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
  const { searchParams } = usePantherLocation();
  const initial = {
    agenda: searchParams.get("agenda")?.slice(0, 36) ?? "",
    q: searchParams.get("q")?.slice(0, 200) ?? "",
    participant: searchParams.get("participant")?.slice(0, 200) ?? "",
    mode: searchParams.get("mode") === "transcripts" ? "transcripts" : "",
  };
  if (status.status === "error") {
    return (
      <Empty>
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
    <TitlecatQueryView
      state={status}
      reason="Use your TitleCat sign-in to keep your meetings private."
    >
      {(connected) =>
        connected && status.rejected ? (
          <Empty>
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
          <Empty>
            <EmptyHeader>
              <EmptyTitle>Your Granola meetings</EmptyTitle>
              <EmptyDescription>
                Search your meetings and add a full transcript, summary or excerpt to a thread.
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
  const signedIn = useTitlecatSignedIn();
  return (
    <PantherPage title="Granola">
      {!hasGranolaBridge() ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Open your meetings in Granola</EmptyTitle>
            <EmptyDescription>
              Use Panther desktop to search your library here. Your personal key stays encrypted on
              that device.
            </EmptyDescription>
          </EmptyHeader>
          <Button size="sm" variant="outline" onClick={() => openGranola()}>
            Open Granola <ArrowUpRightIcon />
          </Button>
        </Empty>
      ) : !signedIn ? (
        <TitlecatQueryView
          state={{ status: "signed-out" }}
          reason="Use your TitleCat sign-in to connect a personal Granola key on this device."
        >
          {() => null}
        </TitlecatQueryView>
      ) : (
        <ConnectedLibrary />
      )}
    </PantherPage>
  );
}
