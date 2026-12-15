import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { GranolaNote } from "@t3tools/contracts";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  LockKeyholeIcon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { wordsHast } from "../../markdown/wordsHast";
import { PANTHER_PAGE_CONTENT } from "../PantherPage";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { IconAction } from "../ui/IconAction";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { meetingTime, meetingTranscript, readNote, readPersonalNotes } from "./granola";
import { openGranola } from "./GranolaAccountRow";
import { MeetingActions } from "./GranolaActions";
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

function Summary({ note }: { readonly note: GranolaNote }) {
  return note.summary ? (
    <div className="pt-4">
      <NoteText text={note.summary} />
    </div>
  ) : (
    <p className="py-5 text-muted-foreground text-sm">
      No summary yet. Open Transcript to read the conversation.
    </p>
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

function MeetingHeader({ note }: { readonly note: GranolaNote }) {
  const tabs = [
    { id: "summary", label: "Summary" },
    { id: "transcript", label: "Transcript" },
    { id: "personal", label: "Private notes" },
  ] as const;
  return (
    <header className={cn(PANTHER_PAGE_CONTENT, "pt-2 text-sm @xl/reader:pt-4")}>
      <h2 className="max-h-24 overflow-y-auto text-balance wrap-anywhere font-semibold text-lg leading-snug tracking-tight @sm/reader:text-xl">
        {note.title}
      </h2>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs leading-5">
        <time dateTime={note.meetingAt}>{meetingTime(note.meetingAt, true)}</time>
        <span className="max-w-full truncate">Notes by {note.owner}</span>
        {note.attendees.length > 0 && (
          <details className="group min-w-0 open:basis-full">
            <summary className="flex min-h-7 w-fit cursor-pointer list-none items-center gap-1 rounded-sm tabular-nums hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11">
              <UsersIcon aria-hidden className="size-4" />
              {note.attendees.length} {note.attendees.length === 1 ? "attendee" : "attendees"}
              <ChevronDownIcon aria-hidden className="size-4 group-open:rotate-180" />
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
      <TabsList
        aria-label="Meeting content"
        className="mt-2 flex flex-wrap gap-x-3 border-b @sm/reader:gap-x-6"
      >
        {tabs.map(({ id, label }) =>
          id === "personal" && !note.hasPersonalNotes ? null : (
            <TabsTab
              key={id}
              value={id}
              data-agent-hidden={id === "personal" ? "" : undefined}
              className="-mb-px flex min-h-11 cursor-pointer items-center gap-1 border-b-2 border-transparent font-medium text-muted-foreground text-sm -outline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-selected:border-primary data-selected:text-foreground"
            >
              {id === "personal" && <LockKeyholeIcon aria-hidden className="size-4" />}
              {label}
            </TabsTab>
          ),
        )}
      </TabsList>
    </header>
  );
}

function Meeting({ note, selection, show }: ReaderProps & { readonly note: GranolaNote }) {
  const host = usePantherPanelHost();
  const [source] = useState(() => meetingTranscript(note.id));
  const tab = selection.tab === "personal" && !note.hasPersonalNotes ? "summary" : selection.tab;
  return (
    <Tabs
      value={tab}
      activation="manual"
      className="flex min-h-0 flex-1 flex-col"
      onValueChange={(next, details) => {
        if (next === "personal" && details.source === "agent") return details.cancel();
        if (next) show({ ...selection, tab: next });
      }}
    >
      <MeetingHeader note={note} />
      <div
        key={`${tab}:${selection.at}`}
        className={cn(PANTHER_PAGE_CONTENT, "min-h-0 flex-1 overflow-y-auto pb-8 text-sm")}
      >
        <TabsPanel value="summary">
          <Summary note={note} />
        </TabsPanel>
        <TabsPanel value="transcript">
          <GranolaTranscript
            note={note}
            source={source}
            at={selection.at}
            jump={(at) => show({ ...selection, at })}
          />
        </TabsPanel>
        {note.hasPersonalNotes && (
          <TabsPanel value="personal" data-agent-hidden="">
            <PrivateNotes id={note.id} />
          </TabsPanel>
        )}
      </div>
      {tab !== "personal" && host?.active !== false && (
        <MeetingActions
          key={host?.threadRef ? scopedThreadKey(host.threadRef) : "new"}
          note={note}
          source={source}
        />
      )}
    </Tabs>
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
      <div className={cn(PANTHER_PAGE_CONTENT, "pt-2 @xl/reader:pt-3")}>
        <div className="-ms-2 flex flex-wrap items-center justify-between gap-1">
          <Button variant="ghost-muted" onClick={() => show()}>
            <ArrowLeftIcon />
            All meetings
          </Button>
          {url && (
            <IconAction label="Open in Granola" onClick={() => openGranola(url)}>
              <ExternalLinkIcon />
            </IconAction>
          )}
        </div>
      </div>
      {state.status === "ready" ? (
        <Meeting note={state.data} selection={selection} show={show} />
      ) : (
        <GranolaStatus state={state} />
      )}
    </article>
  );
}
