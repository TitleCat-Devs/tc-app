import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { GranolaNote, GranolaUtterance } from "@t3tools/contracts";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  Link2Icon,
  LockKeyholeIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { wordsHast } from "../../markdown/wordsHast";
import { useDebouncedValue } from "../../state/queries";
import { NEW_THREAD_HINT } from "../keybindingLabels";
import type { WorkObject } from "../objects/workObject";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { useTitlecatQuery } from "../useTitlecatQuery";
import {
  captureGranolaConnection,
  granolaMessage,
  listNotes,
  meetingTime,
  meetingTranscript,
  readNote,
  readPersonalNotes,
  readTranscript,
  utcTime,
} from "./granola";
import { openGranola } from "./GranolaAccountRow";
import { granolaExcerpt, granolaReference, speakerName } from "./granolaExcerpt";
import { GranolaPages, GranolaQuery, GranolaStatus } from "./GranolaQuery";

export interface MeetingSelection {
  readonly id: string;
  readonly tab: "summary" | "transcript" | "personal";
  readonly at: string | undefined;
}

interface ReaderProps {
  readonly selection: MeetingSelection;
  readonly show: (selection?: MeetingSelection) => void;
}

function AddToThread({ item, noun }: { readonly item: WorkObject; readonly noun: string }) {
  const add = useAddItemsToThread();
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={busy || (!item.body && !item.url)}
        aria-label={`Add ${noun} to thread`}
        aria-busy={busy}
        title={NEW_THREAD_HINT}
        onClick={(event) => {
          setBusy(true);
          void add({
            objects: [item],
            isCurrent: captureGranolaConnection(),
            newThread: event.shiftKey,
          })
            .catch(() => {
              toastManager.add({ type: "error", title: "Couldn’t add this to your thread" });
            })
            .finally(() => setBusy(false));
        }}
      >
        {busy ? <Spinner /> : item.url ? <Link2Icon /> : <PlusIcon />}
        <span>
          Add {noun}
          <span className="hidden @xl/reader:inline"> to thread</span>
        </span>
      </Button>
    </div>
  );
}

type TranscriptSource = ReturnType<typeof meetingTranscript>;

function MeetingActions({
  note,
  source,
}: {
  readonly note: GranolaNote;
  readonly source: TranscriptSource;
}) {
  const add = useAddItemsToThread();
  const request = useRef<AbortController | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancel = () => {
    request.current?.abort();
    request.current = null;
    setCount(null);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- This control unmounts on a change of meeting, destination or account.
  useEffect(() => () => request.current?.abort(), []);
  const attachFullTranscript = (newThread: boolean) => {
    if (request.current) return;
    const controller = new AbortController();
    const isCurrent = captureGranolaConnection();
    request.current = controller;
    setCount(0);
    setError(null);
    void source
      .full(controller.signal, setCount)
      .then(async (items) => {
        if (controller.signal.aborted || !isCurrent()) return;
        if (!items.some((item) => item.text.trim())) {
          setError("There’s no transcript for this meeting.");
          return;
        }
        const item = granolaExcerpt(note, { type: "transcript", selected: items, full: true });
        await add({ objects: [item], isCurrent, newThread });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || !isCurrent()) return;
        const message =
          reason instanceof Error && reason.cause === "oversize"
            ? reason.message
            : granolaMessage(reason);
        setError(message + " Nothing was attached.");
      })
      .finally(() => {
        if (request.current === controller && !controller.signal.aborted) {
          request.current = null;
          setCount(null);
        }
      });
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {count === null ? (
        <>
          <Button
            size="sm"
            aria-label="Add full transcript to thread"
            title={`Your agent gets the entire transcript, even if you selected a passage. ${NEW_THREAD_HINT}`}
            onClick={(event) => attachFullTranscript(event.shiftKey)}
          >
            <PlusIcon />
            <span>
              Add full transcript<span className="hidden @xl/reader:inline"> to thread</span>
            </span>
          </Button>
          <AddToThread item={granolaReference(note)} noun="meeting reference" />
          <p className="basis-full text-muted-foreground text-xs">
            A reference gives your agent only the title, date and Panther link.
          </p>
        </>
      ) : (
        <>
          <span
            role="status"
            className="inline-flex items-center gap-1.5 text-muted-foreground text-xs"
          >
            <Spinner size="sm" />
            {count ? count.toLocaleString() + " passages loaded" : "Loading transcript…"}
          </span>
          <Button size="sm" variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="basis-full text-destructive text-xs">
          {error}
        </p>
      )}
    </div>
  );
}

function NoteText({ text }: { readonly text: string }) {
  // Use inert Markdown without chat's process-wide render cache for personal notes.
  const tree = wordsHast(text, {
    math: false,
    breaks: true,
    escapeHtml: true,
    insights: false,
    extensions: { inert: true },
  });
  return (
    <div className="wrap-anywhere text-sm leading-6 [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:whitespace-pre-wrap [&_ul]:list-disc [&_ul]:pl-5 [&>*+*]:mt-3">
      {toJsxRuntime(tree, { Fragment, jsx, jsxs })}
    </div>
  );
}

function selectedText(root: HTMLElement) {
  const range = document.getSelection();
  const within = range && root.contains(range.anchorNode) && root.contains(range.focusNode);
  return within ? range.toString().trim() : "";
}

function Summary({ note }: { readonly note: GranolaNote }) {
  const [selection, setSelection] = useState("");
  if (!note.summary)
    return <p className="text-muted-foreground text-sm">This meeting has no summary yet.</p>;
  return (
    <>
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 bg-background pb-3">
        <p className="text-muted-foreground text-xs">
          {selection
            ? `${selection.length.toLocaleString()} characters selected`
            : "Select text to add a shorter excerpt."}
        </p>
        <AddToThread
          item={granolaExcerpt(note, { type: "summary", selection })}
          noun={selection ? "excerpt" : "summary"}
        />
      </div>
      <div
        onPointerUp={(e) => setSelection(selectedText(e.currentTarget))}
        onKeyUp={(e) => setSelection(selectedText(e.currentTarget))}
      >
        <NoteText text={note.summary} />
      </div>
    </>
  );
}

function PrivateNotes({ id }: { readonly id: string }) {
  const host = usePantherPanelHost();
  if (host?.active === false) return null;
  return (
    <GranolaQuery load={() => readPersonalNotes(id)}>
      {(text) => (
        <div className="space-y-4">
          <p className="flex items-start gap-2 text-muted-foreground text-xs">
            <LockKeyholeIcon className="size-3.5 shrink-0" />
            Your handwritten notes are excluded from thread attachments.
          </p>
          {text ? (
            <NoteText text={text} />
          ) : (
            <p className="text-muted-foreground text-sm">No private notes for this meeting.</p>
          )}
        </div>
      )}
    </GranolaQuery>
  );
}

function timestamp(item: GranolaUtterance) {
  const time = utcTime(item.start);
  return time ? new Date(time).toLocaleTimeString(undefined, { timeStyle: "medium" }) : "";
}

function TranscriptRows({
  note,
  items,
  more,
}: {
  readonly note: GranolaNote;
  readonly items: readonly GranolaUtterance[];
  readonly more: ReactNode;
}) {
  const [selecting, setSelecting] = useState(false);
  const [checked, setChecked] = useState<ReadonlyMap<number, string>>(new Map());
  const choosing = selecting || checked.size > 0;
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
  const shorten = (index: number, root: HTMLElement) => {
    const text = selectedText(root);
    if (text) choose(index, text);
  };
  if (!items.length && !more)
    return (
      <p className="text-muted-foreground text-sm">No transcript is available for this meeting.</p>
    );
  return (
    <>
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b bg-background py-2">
        {choosing ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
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
              <p className="text-muted-foreground text-xs">Choose one or more passages.</p>
            )}
          </>
        ) : (
          <>
            <p className="text-muted-foreground text-xs">Highlight text to add an excerpt.</p>
            <Button size="sm" variant="ghost-muted" onClick={() => setSelecting(true)}>
              Select passages
            </Button>
          </>
        )}
      </div>
      <ol aria-label="Transcript passages">
        {items.map((item, index) => {
          const time = timestamp(item);
          const name = speakerName(note, item);
          const active = checked.has(index);
          return (
            <li
              // oxlint-disable-next-line react/no-array-index-key -- Granola provides no utterance IDs and pages only append.
              key={index}
              className={`-mx-2 flex items-start gap-3 rounded-md px-2 py-2.5 ${active ? "bg-accent" : choosing ? "hover:bg-muted/50" : ""}`}
            >
              {choosing && (
                <div className="mt-1">
                  <Checkbox
                    aria-label={`Select passage ${index + 1} by ${name} ${time}`}
                    checked={active}
                    onCheckedChange={(next) => choose(index, next ? item.text : "")}
                  />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-2 text-xs">
                  <span className="font-medium">{name}</span>
                  {time && (
                    <time
                      className="text-muted-foreground tabular-nums"
                      dateTime={item.start ?? undefined}
                    >
                      {time}
                    </time>
                  )}
                </div>
                <p
                  className="mt-1 wrap-anywhere whitespace-pre-wrap text-sm leading-relaxed"
                  onPointerUp={(event) => shorten(index, event.currentTarget)}
                  onKeyUp={(event) => shorten(index, event.currentTarget)}
                >
                  {item.text}
                </p>
                {active && checked.get(index) !== item.text && (
                  <p className="mt-1 wrap-anywhere text-muted-foreground text-xs">
                    Selected “{checked.get(index)}”
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {more}
    </>
  );
}

function Transcript({
  note,
  at,
  jump,
  source,
}: {
  readonly source: TranscriptSource;
  readonly note: GranolaNote;
  readonly at: string | undefined;
  readonly jump: (at: string | undefined) => void;
}) {
  const [search, setSearch] = useState("");
  const term = useDebouncedValue(search.trim(), 350);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="min-w-40 flex-1">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label="Search this transcript"
            placeholder="Search this transcript"
            autoComplete="off"
            maxLength={100}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <InputGroupAddon align="inline-end">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Clear transcript search"
                onClick={() => setSearch("")}
              >
                <XIcon />
              </Button>
            </InputGroupAddon>
          )}
        </InputGroup>
        {at && (
          <Button size="sm" variant="ghost" onClick={() => jump(undefined)}>
            From the start
          </Button>
        )}
      </div>
      {term && (
        <GranolaQuery
          key={term}
          load={(signal) =>
            listNotes({ type: "notes", transcripts: true, within: note.id, search: term }, signal)
          }
        >
          {(page) => {
            const passages = page.notes.find((row) => row.id === note.id)?.passages ?? [];
            if (!passages.length)
              return <p className="text-muted-foreground text-sm">No matching passages.</p>;
            return passages.map((passage) => (
              <button
                type="button"
                className="rounded-md bg-muted p-3 text-left text-sm hover:bg-accent"
                key={`${passage.start}:${passage.text}`}
                onClick={() => {
                  setSearch("");
                  jump(utcTime(passage.start));
                }}
              >
                <span className="mb-1 block font-medium text-muted-foreground text-xs">
                  {passage.start
                    ? `Read from ${meetingTime(passage.start)}`
                    : "Timing unavailable · Read from start"}
                </span>
                “{passage.text}”
              </button>
            ));
          }}
        </GranolaQuery>
      )}
      <GranolaPages
        key={at}
        load={(cursor) => (at ? readTranscript(note.id, at, cursor) : source.read(cursor))}
      >
        {(pages, more) => (
          <TranscriptRows note={note} items={pages.flatMap((page) => page.items)} more={more} />
        )}
      </GranolaPages>
    </div>
  );
}

function Meeting({ note, selection, show }: ReaderProps & { readonly note: GranolaNote }) {
  const host = usePantherPanelHost();
  const [source] = useState(() => meetingTranscript(note.id));
  const tab = selection.tab === "personal" && !note.hasPersonalNotes ? "summary" : selection.tab;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pt-3 @xl/reader:px-7">
        <h2 className="max-h-24 overflow-y-auto wrap-anywhere font-semibold text-xl leading-snug">
          {note.title}
        </h2>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-muted-foreground text-xs">
          <time dateTime={note.meetingAt}>{meetingTime(note.meetingAt, true)}</time>
          <span className="truncate">Notes by {note.owner}</span>
        </div>
        {note.attendees.length > 0 && (
          <details className="group text-muted-foreground text-xs">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-1 hover:text-foreground">
              {note.attendees.length} {note.attendees.length === 1 ? "attendee" : "attendees"}
              <ChevronDownIcon className="size-3.5 group-open:rotate-180" />
            </summary>
            <ul className="mt-1 max-h-24 overflow-y-auto">
              {note.attendees.map((person) => (
                <li className="wrap-anywhere py-0.5" key={person.email || person.name}>
                  {[person.name, person.email].filter(Boolean).join(" · ")}
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="flex flex-col gap-2 pb-3">
          <ToggleGroup
            aria-label="Meeting content"
            value={[tab]}
            onValueChange={([next]) => {
              if (next === "summary" || next === "personal" || next === "transcript")
                show({ ...selection, tab: next });
            }}
          >
            <Toggle value="summary">Summary</Toggle>
            <Toggle value="transcript">Transcript</Toggle>
            {note.hasPersonalNotes && (
              <Toggle value="personal">
                <LockKeyholeIcon />
                Private notes
              </Toggle>
            )}
          </ToggleGroup>
          {tab !== "personal" && host?.active !== false && (
            <MeetingActions
              key={host ? scopedThreadKey(host.threadRef) : "new"}
              note={note}
              source={source}
            />
          )}
        </div>
      </div>
      <div
        key={`${tab}:${selection.at}`}
        className="min-h-0 flex-1 overflow-y-auto border-t scrollbar-gutter-both"
      >
        <div className="mx-auto max-w-3xl px-4 pt-4 pb-8 @xl/reader:px-7">
          {tab === "personal" ? (
            <PrivateNotes id={note.id} />
          ) : tab === "transcript" ? (
            <Transcript
              note={note}
              source={source}
              at={selection.at}
              jump={(at) => show({ ...selection, at })}
            />
          ) : (
            <Summary note={note} />
          )}
        </div>
      </div>
    </div>
  );
}

export function GranolaReader({ selection, show }: ReaderProps) {
  const state = useTitlecatQuery(selection.id, () => readNote(selection.id));
  const url = state.status === "ready" ? state.data.url : null;
  return (
    <article
      aria-label="Meeting"
      className="@container/reader flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex flex-wrap items-center justify-between gap-1 px-2 pt-2">
        <Button size="sm" variant="ghost-muted" onClick={() => show()}>
          <ArrowLeftIcon />
          All meetings
        </Button>
        {url && (
          <Button size="sm" variant="ghost-muted" onClick={() => openGranola(url)}>
            Open in Granola <ArrowUpRightIcon />
          </Button>
        )}
      </div>
      {state.status === "ready" ? (
        <Meeting note={state.data} selection={selection} show={show} />
      ) : (
        <GranolaStatus state={state} />
      )}
    </article>
  );
}
