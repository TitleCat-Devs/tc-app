import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ComposerContextRecord } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import {
  BugIcon,
  Building2Icon,
  CalendarIcon,
  ExternalLinkIcon,
  FileTextIcon,
  HashIcon,
  Link2Icon,
  MailIcon,
  TicketIcon,
  Unlink2Icon,
  UserIcon,
} from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { ContextChipPopover, UnresolvedChip } from "~/components/contextChipParts";
import { Button } from "~/components/ui/button";
import { useRightPanelStore } from "~/rightPanelStore";
import { readThreadShell } from "~/state/entities";

import { externalItemUrl, itemHref, itemKindNoun, type ItemKind } from "../links/itemRef";
import {
  linkItemsToSession,
  unlinkItemsFromSession,
  useMySessions,
} from "../links/itemSessionsStore";
import { usePantherDraftContextRecord } from "../panel/pantherComposerContextStore";
import { parsePantherHref } from "../panel/pantherSurface";
import { useActiveThreadRef } from "../panel/useActiveThreadRef";
import {
  readWorkObject,
  SESSION_NOTE_KIND,
  WORK_OBJECT_KIND,
  workObjectRef,
  type WorkObject,
} from "./workObject";

/**
 * How a sent message shows Panther's context records: a chip for each work item, nothing for the
 * session note. Undefined for any other record, which T3 renders as usual.
 */
export function renderPantherContextReference(
  record: ComposerContextRecord | undefined,
): ReactNode | undefined {
  if (record === undefined || !("payload" in record)) return undefined;
  if (record.kind === SESSION_NOTE_KIND) return null;
  if (record.kind !== WORK_OBJECT_KIND) return undefined;
  const object = Option.getOrUndefined(readWorkObject(record.payload));
  return object === undefined ? undefined : <WorkObjectChip object={object} />;
}

/** Renders a draft `panther-item` chip inside TipTap's composer from Panther's draft context store. */
export function PantherDraftContextChip({
  contextId,
  label,
}: {
  readonly contextId: string;
  readonly label: string;
}) {
  const record = usePantherDraftContextRecord(contextId);
  if (record !== undefined && "payload" in record) {
    const object = Option.getOrUndefined(readWorkObject(record.payload));
    if (object !== undefined) return <WorkObjectChip object={object} />;
  }
  return <UnresolvedChip label={label} tooltip="Panther work item" />;
}

function WorkObjectIcon({ kind, className }: { kind: ItemKind; className?: string }) {
  switch (kind) {
    case "slack-message":
    case "slack-conversation":
      return <HashIcon className={className} />;
    case "email":
      return <MailIcon className={className} />;
    case "calendar-event":
      return <CalendarIcon className={className} />;
    case "crm-issue":
      return <TicketIcon className={className} />;
    case "crm-company":
      return <Building2Icon className={className} />;
    case "crm-person":
      return <UserIcon className={className} />;
    case "sentry-issue":
      return <BugIcon className={className} />;
    default:
      return <FileTextIcon className={className} />;
  }
}

function WorkObjectChip({ object }: { object: WorkObject }) {
  return (
    <ContextChipPopover
      kind="file"
      icon={<WorkObjectIcon kind={object.kind} />}
      label={object.title}
      accessibleLabel={`${itemKindNoun(object.kind)}: ${object.title}`}
    >
      <WorkObjectCard object={object} />
    </ContextChipPopover>
  );
}

/** The item as its page would show it: where it's from, who wrote it, and its thread. */
function WorkObjectCard({ object }: { object: WorkObject }) {
  const navigate = useNavigate();
  const activeThreadRef = useActiveThreadRef();
  const mySessions = useMySessions();
  const ref = workObjectRef(object);
  const href = ref === null ? null : itemHref(ref);
  const external = (ref === null ? null : externalItemUrl(ref)) ?? object.link ?? null;
  const thread = object.thread ?? [];
  const activeSession =
    activeThreadRef !== null ? mySessions.get(scopedThreadKey(activeThreadRef)) : undefined;
  const isLinked =
    ref !== null && (activeSession?.items.some((item) => item.id === ref.id) ?? false);
  const openHref = () => {
    if (href === null) return;
    const pantherTarget = parsePantherHref(href);
    if (pantherTarget !== null && activeThreadRef !== null) {
      useRightPanelStore.getState().openPanther(activeThreadRef, pantherTarget);
      return;
    }
    void navigate({ href });
  };
  const toggleLink = () => {
    if (ref === null || activeThreadRef === null) return;
    if (isLinked) {
      unlinkItemsFromSession(activeThreadRef, [ref.id]);
    } else {
      const title = readThreadShell(activeThreadRef)?.title || object.title || "Thread";
      linkItemsToSession(activeThreadRef, [ref], { title, status: "idle" });
    }
  };
  return (
    <div className="flex max-h-[min(30rem,70vh)] min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
        <WorkObjectIcon kind={object.kind} className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{object.source}</span>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {ref !== null && activeThreadRef !== null ? (
            <Button size="xs" variant="ghost" onClick={toggleLink}>
              {isLinked ? <Unlink2Icon /> : <Link2Icon />}
              {isLinked ? "Unlink" : "Link"}
            </Button>
          ) : null}
          {href !== null ? (
            <Button size="xs" variant="ghost" onClick={openHref}>
              Open
            </Button>
          ) : null}
          {external !== null ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Open in its app"
              render={<a href={external} target="_blank" rel="noreferrer" />}
            >
              <ExternalLinkIcon />
            </Button>
          ) : null}
        </div>
      </div>
      {object.kind === "slack-message" ? null : (
        <p className="font-medium text-sm leading-snug">{object.title}</p>
      )}
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
        {object.fields && object.fields.length > 0 ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            {object.fields.map((field) => (
              <Fragment key={field.label}>
                <dt className="text-muted-foreground">{field.label}</dt>
                <dd className="min-w-0 break-words">{field.value}</dd>
              </Fragment>
            ))}
          </dl>
        ) : null}
        {object.body.trim() !== "" || object.author !== undefined ? <Entry entry={object} /> : null}
        {thread.length > 0 ? (
          <div className="flex flex-col gap-3 border-l pl-3">
            <p className="text-muted-foreground text-xs">
              {threadHeading(object.kind, thread.length)}
            </p>
            {thread.map((entry) => (
              <Entry
                key={`${entry.at ?? ""}-${entry.author}-${entry.body.slice(0, 80)}`}
                entry={entry}
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function threadHeading(kind: ItemKind, count: number) {
  const plural = (one: string, many: string) => (count === 1 ? `1 ${one}` : `${count} ${many}`);
  switch (kind) {
    case "crm-issue":
      return plural("comment", "comments");
    case "crm-company":
      return "Recent activity";
    case "email":
      return plural("earlier message", "earlier messages");
    default:
      return plural("more message in the thread", "more messages in the thread");
  }
}

const timeLabel = (at: string | undefined) => {
  if (at === undefined) return null;
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

function Entry({ entry }: { entry: Pick<WorkObject, "author" | "avatarUrl" | "at" | "body"> }) {
  const time = timeLabel(entry.at);
  return (
    <div className="flex min-w-0 gap-2">
      {entry.author !== undefined ? (
        entry.avatarUrl ? (
          <img src={entry.avatarUrl} alt="" className="size-6 shrink-0 rounded-md object-cover" />
        ) : (
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted font-medium text-muted-foreground text-xs">
            {entry.author.charAt(0).toUpperCase()}
          </span>
        )
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {entry.author !== undefined || time !== null ? (
          <p className="flex min-w-0 items-baseline gap-1.5 text-xs">
            {entry.author !== undefined ? (
              <span className="truncate font-semibold text-foreground">{entry.author}</span>
            ) : null}
            {time !== null ? <span className="shrink-0 text-muted-foreground">{time}</span> : null}
          </p>
        ) : null}
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
          <Linkified text={entry.body} />
        </p>
      </div>
    </div>
  );
}

const URL_PATTERN = /(https?:\/\/[^\s<>()]+)/g;

function Linkified({ text }: { text: string }) {
  const parts: Array<{ readonly at: number; readonly text: string; readonly url: boolean }> = [];
  let at = 0;
  for (const [index, part] of text.split(URL_PATTERN).entries()) {
    parts.push({ at, text: part, url: index % 2 === 1 });
    at += part.length;
  }
  return parts.map((part) =>
    part.url ? (
      <a
        key={part.at}
        href={part.text}
        target="_blank"
        rel="noreferrer"
        className="text-primary underline-offset-2 hover:underline"
      >
        {part.text}
      </a>
    ) : (
      <Fragment key={part.at}>{part.text}</Fragment>
    ),
  );
}
