import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { GranolaNote } from "@t3tools/contracts";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  LockKeyholeIcon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import { Button } from "../../components/ui/button";
import { wordsHast } from "../../markdown/wordsHast";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { meetingTime, meetingTranscript, readNote, readPersonalNotes } from "./granola";
import { openGranola } from "./GranolaAccountRow";
import { AddToThread, MeetingActions } from "./GranolaActions";
import { granolaExcerpt } from "./granolaExcerpt";
import { GranolaQuery, GranolaStatus } from "./GranolaQuery";
import { GranolaTranscript } from "./GranolaTranscript";

export interface MeetingSelection {
  readonly id: string;
  readonly tab: "summary" | "transcript" | "personal";
  readonly at: string | undefined;
}

interface ReaderProps {
  readonly selection: MeetingSelection;
  readonly show: (selection?: MeetingSelection) => void;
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
    <div className="select-text text-pretty wrap-anywhere text-sm leading-6 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_:is(h1,h2,h3,h4)]:text-balance [&_:is(h1,h2,h3,h4)]:font-semibold [&_:is(h1,h2,h3,h4)]:tracking-tight [&_:is(h1,h2,h3)]:text-base [&_li]:my-1 [&_li]:pl-0.5 [&_li]:marker:text-muted-foreground [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:whitespace-pre-wrap [&_strong]:font-semibold [&_table]:block [&_table]:overflow-x-auto [&_ul]:list-disc [&_ul]:pl-5 [&>*+*]:mt-2 [&>*+:is(h1,h2,h3,h4)]:mt-6">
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
    return (
      <p className="py-5 text-muted-foreground text-sm">
        No summary yet. Open Transcript to read the conversation.
      </p>
    );
  return (
    <>
      <div className="sticky top-0 z-10 mb-1 flex min-h-12 flex-wrap items-center justify-between gap-1 bg-background py-2">
        {selection ? (
          <Button
            size="sm"
            variant="ghost-muted"
            onClick={() => {
              document.getSelection()?.removeAllRanges();
              setSelection("");
            }}
          >
            Clear selection
          </Button>
        ) : (
          <p className="text-muted-foreground text-xs">Select text for an excerpt</p>
        )}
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
        <div className="space-y-4 pt-4">
          <p className="flex items-start gap-2 text-muted-foreground text-xs">
            <LockKeyholeIcon className="size-4 shrink-0" />
            Private notes stay out of thread attachments.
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

function MeetingHeader({ note, selection, show }: ReaderProps & { readonly note: GranolaNote }) {
  const tabs = [
    { id: "summary", label: "Summary" },
    { id: "transcript", label: "Transcript" },
    { id: "personal", label: "Private notes" },
  ] as const;
  return (
    <header className="mx-auto w-full max-w-[72ch] text-sm">
      <h2 className="max-h-24 overflow-y-auto text-balance wrap-anywhere font-semibold text-lg leading-snug tracking-tight @sm/reader:text-xl">
        {note.title}
      </h2>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs leading-5">
        <time dateTime={note.meetingAt}>{meetingTime(note.meetingAt, true)}</time>
        <span className="max-w-full truncate">Notes by {note.owner}</span>
        {note.attendees.length > 0 && (
          <details className="group min-w-0 open:basis-full">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
              <UsersIcon className="size-4" />
              {note.attendees.length} {note.attendees.length === 1 ? "attendee" : "attendees"}
              <ChevronDownIcon className="size-4 group-open:rotate-180" />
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
      </div>
      <nav
        aria-label="Meeting content"
        className="mt-2 flex flex-wrap gap-x-4 border-b @sm/reader:gap-x-6"
      >
        {tabs.map(({ id, label }) =>
          id === "personal" && !note.hasPersonalNotes ? null : (
            <button
              key={id}
              type="button"
              aria-current={selection.tab === id ? "page" : undefined}
              className="-mb-px flex min-h-11 cursor-pointer items-center gap-1 border-b-2 border-transparent font-medium text-muted-foreground text-sm -outline-offset-2 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:border-primary aria-[current=page]:text-foreground"
              onClick={() => show({ ...selection, tab: id })}
            >
              {id === "personal" && <LockKeyholeIcon className="size-4" />}
              {label}
            </button>
          ),
        )}
      </nav>
    </header>
  );
}

function Meeting({ note, selection, show }: ReaderProps & { readonly note: GranolaNote }) {
  const host = usePantherPanelHost();
  const [source] = useState(() => meetingTranscript(note.id));
  const tab = selection.tab === "personal" && !note.hasPersonalNotes ? "summary" : selection.tab;
  return (
    <>
      <div className="px-4 pt-2 @xl/reader:px-7 @xl/reader:pt-4">
        <MeetingHeader note={note} selection={{ ...selection, tab }} show={show} />
      </div>
      <div
        key={`${tab}:${selection.at}`}
        className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-2.5 pb-8 @xl/reader:px-5.5"
      >
        <div className="mx-auto max-w-[72ch] text-sm">
          {tab === "personal" ? (
            <PrivateNotes id={note.id} />
          ) : tab === "transcript" ? (
            <GranolaTranscript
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
      {tab !== "personal" && host?.active !== false && (
        <MeetingActions
          key={host ? scopedThreadKey(host.threadRef) : "new"}
          note={note}
          source={source}
        />
      )}
    </>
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
      <div className="flex flex-wrap items-center justify-between gap-1 px-1.5 pt-2 @xl/reader:px-4 @xl/reader:pt-3">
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
