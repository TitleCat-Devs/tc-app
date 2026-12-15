import type { GranolaNote, GranolaUtterance } from "@t3tools/contracts";
import { useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { useDebouncedValue } from "../../state/queries";
import { SearchField } from "../ui/SearchField";
import { listNotes, meetingTime, readTranscript, utcTime } from "./granola";
import type { TranscriptSource } from "./GranolaActions";
import { speakerName } from "./granolaExcerpt";
import { GranolaPages } from "./GranolaQuery";
import { PassageMatches } from "./GranolaSearch";

interface TranscriptProps {
  readonly note: GranolaNote;
  readonly at: string | undefined;
  readonly jump: (at: string | undefined) => void;
}

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });

function speakerTurns(items: readonly GranolaUtterance[]) {
  const turns: { first: number; lines: [GranolaUtterance, ...GranolaUtterance[]] }[] = [];
  for (const [index, item] of items.entries()) {
    const last = turns.at(-1);
    if (last?.lines[0].speaker === item.speaker) last.lines.push(item);
    else turns.push({ first: index, lines: [item] });
  }
  return turns;
}

function TranscriptMatches({
  id,
  term,
  jump,
}: {
  readonly id: string;
  readonly term: string;
  readonly jump: TranscriptProps["jump"];
}) {
  return (
    <GranolaPages
      key={term}
      load={(cursor, signal) =>
        listNotes(
          {
            type: "notes",
            transcripts: true,
            within: id,
            search: term,
            ...(cursor ? { cursor } : {}),
          },
          signal,
        )
      }
    >
      {(pages, next) => {
        const passages = pages.flatMap(
          (page) => page.notes.find((row) => row.id === id)?.passages ?? [],
        );
        return (
          <>
            {passages.length > 0 ? (
              <PassageMatches passages={passages} term={term} jump={jump} />
            ) : (
              !next && <p className="text-muted-foreground text-sm">No matching passages.</p>
            )}
            {next}
          </>
        );
      }}
    </GranolaPages>
  );
}

function TranscriptRows({
  note,
  jump,
  items,
  more,
}: Omit<TranscriptProps, "at"> & {
  readonly items: readonly GranolaUtterance[];
  readonly more: ReactNode;
}) {
  const [search, setSearch] = useState("");
  const debounced = useDebouncedValue(search.trim(), 350);
  const term = search.trim() ? debounced : "";
  return (
    <>
      <div className="sticky top-0 z-10 flex min-h-14 items-center bg-background py-2">
        <SearchField
          label="Search this transcript"
          placeholder="Find in transcript"
          clearLabel="Clear transcript search"
          maxLength={100}
          value={search}
          onValueChange={setSearch}
        />
      </div>
      {term ? (
        <TranscriptMatches
          id={note.id}
          term={term}
          jump={(time) => {
            setSearch("");
            jump(time);
          }}
        />
      ) : !items.length && !more ? (
        <p className="text-muted-foreground text-sm">
          No transcript is available for this meeting.
        </p>
      ) : (
        <>
          <ol aria-label="Transcript passages" className="space-y-5 pt-1">
            {speakerTurns(items).map(({ first, lines }, turn, turns) => {
              const start = utcTime(lines[0].start);
              const previous = utcTime(turns[turn - 1]?.lines[0].start);
              const sameMinute = start?.slice(0, 16) === previous?.slice(0, 16);
              const name = speakerName(note, lines[0]);
              return (
                <li key={first} className="group/turn">
                  <div className="mb-1 flex select-none flex-wrap items-baseline gap-x-2">
                    <span className="wrap-anywhere font-semibold text-sm">{name}</span>
                    {start && (
                      <time
                        className={`text-muted-foreground text-xs tabular-nums ${sameMinute ? "opacity-0 group-hover/turn:opacity-100" : ""}`}
                        dateTime={start}
                      >
                        {clock.format(new Date(start))}
                      </time>
                    )}
                  </div>
                  <div className="select-text text-pretty wrap-anywhere whitespace-pre-wrap text-sm leading-6">
                    {lines.map((item) => item.text).join(" ")}
                  </div>
                </li>
              );
            })}
          </ol>
          {more}
        </>
      )}
    </>
  );
}

export function GranolaTranscript({
  source,
  note,
  at,
  jump,
}: TranscriptProps & { readonly source: TranscriptSource }) {
  return (
    <>
      {at && (
        <div className="flex flex-wrap items-center pt-2 justify-between gap-2 text-muted-foreground text-xs">
          Reading from {meetingTime(at)}
          <Button size="sm" variant="ghost" onClick={() => jump(undefined)}>
            From the start
          </Button>
        </div>
      )}
      <GranolaPages
        key={at}
        load={(cursor) => (at ? readTranscript(note.id, at, cursor) : source.read(cursor))}
      >
        {(pages, more) => (
          <TranscriptRows
            note={note}
            jump={jump}
            items={pages.flatMap((page) => page.items)}
            more={more}
          />
        )}
      </GranolaPages>
    </>
  );
}
