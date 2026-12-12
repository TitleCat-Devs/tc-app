import type { GranolaNote, GranolaUtterance } from "@t3tools/contracts";
import { Fragment, useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { useDebouncedValue } from "../../state/queries";
import { listNotes, meetingTime, readTranscript, utcTime } from "./granola";
import { AddToThread, type TranscriptSource } from "./GranolaActions";
import { granolaExcerpt, speakerName } from "./granolaExcerpt";
import { GranolaPages } from "./GranolaQuery";
import { GranolaSearch, PassageMatches } from "./GranolaSearch";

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

// Restrict each slice to the original speech. A range can cross names, times and selection controls.
function highlightedSpeech(root: HTMLElement) {
  const selection = document.getSelection();
  const result = new Map<number, string>();
  if (
    !selection ||
    selection.isCollapsed ||
    !root.contains(selection.anchorNode) ||
    !root.contains(selection.focusNode)
  )
    return result;
  const range = selection.getRangeAt(0);
  for (const line of root.querySelectorAll<HTMLElement>("[data-passage]")) {
    if (!range.intersectsNode(line)) continue;
    const slice = range.cloneRange();
    if (!line.contains(slice.startContainer)) slice.setStart(line, 0);
    if (!line.contains(slice.endContainer)) slice.setEnd(line, line.childNodes.length);
    const text = slice.toString().trim();
    if (text) result.set(Number(line.dataset.passage), text);
  }
  return result;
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
  const [selecting, setSelecting] = useState(false);
  const [checked, setChecked] = useState<ReadonlyMap<number, string>>(new Map());
  const selected = items.flatMap((item, index) => {
    const text = checked.get(index);
    return text ? [{ ...item, text }] : [];
  });
  const choose = (index: number, text: string) => {
    const updated = new Map(checked);
    if (text) updated.set(index, text);
    else updated.delete(index);
    setChecked(updated);
  };
  const highlight = (root: HTMLElement) => {
    const speech = highlightedSpeech(root);
    if (!selecting && (checked.size || speech.size)) setChecked(speech);
    else if (speech.size) setChecked(new Map([...checked, ...speech]));
  };
  return (
    <>
      <div className="sticky top-0 z-10 flex min-h-14 items-center justify-between gap-2 bg-background py-2">
        {selecting || selected.length > 0 ? (
          <>
            <Button
              size="sm"
              variant="ghost-muted"
              onClick={() => {
                document.getSelection()?.removeAllRanges();
                setChecked(new Map());
                setSelecting(false);
              }}
            >
              {selected.length ? `Clear (${selected.length})` : "Cancel"}
            </Button>
            {selected.length ? (
              <AddToThread
                item={granolaExcerpt(note, { type: "transcript", selected })}
                noun="excerpt"
              />
            ) : (
              <p className="text-muted-foreground text-xs">Choose or highlight passages</p>
            )}
          </>
        ) : (
          <>
            <GranolaSearch value={search} onChange={setSearch} transcripts />
            {!search && items.length > 0 && (
              <Button
                size="sm"
                variant="ghost-muted"
                aria-label="Select passages"
                title="Choose passages or highlight text for an excerpt"
                onClick={() => setSelecting(true)}
              >
                <span>
                  Select<span className="hidden @sm/reader:inline"> passages</span>
                </span>
              </Button>
            )}
          </>
        )}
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
          <ol
            aria-label="Transcript passages"
            className="space-y-5 pt-1"
            onPointerUp={(event) => highlight(event.currentTarget)}
            onKeyUp={(event) => highlight(event.currentTarget)}
          >
            {speakerTurns(items).map(({ first, lines }, turn, turns) => {
              const start = utcTime(lines[0].start);
              const previous = utcTime(turns[turn - 1]?.lines[0].start);
              const sameMinute = start?.slice(0, 16) === previous?.slice(0, 16);
              const name = speakerName(note, lines[0]);
              return (
                <li key={first} className="group/turn">
                  <div className="mb-1 flex select-none flex-wrap items-baseline gap-x-2">
                    <span className="wrap-anywhere font-semibold text-sm">{name}</span>
                    {!selecting && start && (
                      <time
                        className={`text-muted-foreground text-xs tabular-nums ${sameMinute ? "opacity-0 group-hover/turn:opacity-100" : ""}`}
                        dateTime={start}
                      >
                        {clock.format(new Date(start))}
                      </time>
                    )}
                  </div>
                  <div className="select-text text-pretty wrap-anywhere whitespace-pre-wrap text-sm leading-6">
                    {lines.map((item, offset) => {
                      const index = first + offset;
                      const text = <span data-passage={index}>{item.text}</span>;
                      if (!selecting)
                        return (
                          <Fragment key={index}>
                            {offset > 0 && " "}
                            {text}
                          </Fragment>
                        );
                      const time = utcTime(item.start);
                      const timestamp = time ? clock.format(new Date(time)) : "";
                      const active = checked.get(index);
                      return (
                        <div
                          key={index}
                          className={`-mx-2 flex min-h-11 items-start gap-3 rounded-md px-2 py-2 ${active ? "bg-primary/10" : "hover:bg-muted"}`}
                        >
                          <div className="mt-1 flex">
                            <Checkbox
                              aria-label={`Select passage ${index + 1} by ${name} ${timestamp}`}
                              checked={!!active}
                              onCheckedChange={(next) => choose(index, next ? item.text : "")}
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            {time && (
                              <time
                                className="mr-2 select-none text-muted-foreground text-xs tabular-nums"
                                dateTime={time}
                              >
                                {timestamp}
                              </time>
                            )}
                            {text}
                            {active && active !== item.text && (
                              <p className="mt-1 select-none text-muted-foreground text-xs">
                                Selected “{active}”
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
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
