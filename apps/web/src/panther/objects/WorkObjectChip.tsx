import { inspectRecordHref } from "../records/recordInspector";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ComposerContextRecord } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import {
  ArrowUpRightIcon,
  BugIcon,
  Building2Icon,
  CalendarIcon,
  CircleDashedIcon,
  ExternalLinkIcon,
  FileTextIcon,
  HashIcon,
  Link2Icon,
  MailIcon,
  FileSearchIcon,
  NotebookTextIcon,
  UsersRoundIcon,
  TicketIcon,
  Unlink2Icon,
  UserIcon,
} from "lucide-react";
import { TeamTranscriptContext } from "../team-sessions/threadAuthor";
import { Fragment, type ReactNode, use, useState } from "react";

import {
  ContextChipPopover,
  ContextChipShell,
  UnresolvedChip,
} from "~/components/contextChipParts";
import { IconAction } from "../ui/IconAction";
import { useRightPanelStore } from "~/rightPanelStore";
import { toastManager } from "~/components/ui/toast";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { sessionItemGroup } from "../links/sessionItems";

import {
  activityItem,
  externalItemUrl,
  itemHref,
  itemKindNoun,
  type ItemKind,
} from "../links/itemRef";
import {
  linkItemsToSession,
  readMySessions,
  unlinkItemsFromSession,
  useMySessions,
} from "../links/itemSessionsStore";
import {
  useDraftItemsReady,
  usePantherDraftContextRecord,
} from "../panel/pantherComposerContextStore";
import { parsePantherHref } from "../panel/pantherSurface";
import { useActiveThreadRef } from "../panel/useActiveThreadRef";
import {
  chipTitle,
  estimateWorkObjectInput,
  readWorkObject,
  SESSION_NOTE_KIND,
  WORK_OBJECT_KIND,
  workObjectRef,
  workObjectRefs,
  type WorkObject,
} from "./workObject";

async function verifiedSlackLinks(id: string, epoch: number) {
  const { resolveWorkspaceReference } = await import("../links/workspaceReference");
  if (epoch !== titlecatSessionEpoch()) return [];
  return resolveWorkspaceReference(id, AbortSignal.timeout(15_000));
}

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

/** The collapsed mobile composer is itself a button, so its chips must be inert. */
export function PantherDraftContextChip({
  contextId,
  label,
  collapsed = false,
}: {
  readonly contextId: string;
  readonly label: string;
  readonly collapsed?: boolean;
}) {
  const record = usePantherDraftContextRecord(contextId);
  const ready = useDraftItemsReady();
  const object =
    record && "payload" in record
      ? Option.getOrUndefined(readWorkObject(record.payload))
      : undefined;
  if (collapsed) {
    return object ? (
      <ContextChipShell
        kind="file"
        icon={<WorkObjectIcon kind={object.kind} />}
        label={chipTitle(object)}
      />
    ) : (
      <ContextChipShell state="unresolved" icon={<CircleDashedIcon />} label={label} />
    );
  }
  if (object) return <WorkObjectChip object={object} draft />;
  if (!ready)
    return (
      <ContextChipShell
        state="unresolved"
        icon={<CircleDashedIcon />}
        label={label + " · Restoring…"}
      />
    );
  return (
    <UnresolvedChip
      label={`${label} · Reattach`}
      tooltip="This attachment expired. Remove the chip and add the item again from your current account."
    />
  );
}

function WorkObjectIcon({ kind, className }: { kind: ItemKind; className?: string }) {
  switch (kind) {
    case "slack-message":
    case "slack-conversation":
      return <HashIcon className={className} />;
    case "granola-note":
      return <NotebookTextIcon className={className} />;
    case "team-session":
      return <UsersRoundIcon className={className} />;
    case "titlecat-record":
      return <FileSearchIcon className={className} />;
    case "shared-mail":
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

function WorkObjectChip({ object, draft = false }: { object: WorkObject; draft?: boolean }) {
  return (
    <ContextChipPopover
      kind="file"
      icon={<WorkObjectIcon kind={object.kind} />}
      label={chipTitle(object)}
      accessibleLabel={`${itemKindNoun(object.kind)}: ${chipTitle(object)}`}
    >
      <WorkObjectCard object={object} draft={draft} />
    </ContextChipPopover>
  );
}

/** The item as its page would show it: where it's from, who wrote it, and its thread. */
function WorkObjectCard({ object, draft }: { object: WorkObject; draft: boolean }) {
  const navigate = useNavigate();
  const activeThread = useActiveThreadRef();
  const activeThreadRef = use(TeamTranscriptContext) ? null : activeThread;
  const mySessions = useMySessions();
  const ref = workObjectRef(object);
  const href = ref === null ? null : itemHref(ref);
  const link = (ref === null ? null : externalItemUrl(ref)) ?? object.link;
  const external = link && /^https?:\/\//i.test(link) ? link : null;
  const thread = object.thread ?? [];
  const preview =
    draft && (object.complete || object.kind === "team-session")
      ? estimateWorkObjectInput(object)
      : null;
  const activeSession =
    activeThreadRef !== null ? mySessions.get(scopedThreadKey(activeThreadRef)) : undefined;
  const [linking, setLinking] = useState(false);
  const refs = workObjectRefs(object);
  const matches = activeSession?.items.filter((item) =>
    refs.some(
      (source) => source.id === item.id || sessionItemGroup(source) === sessionItemGroup(item),
    ),
  );
  const openHref = () => {
    if (href === null) return;
    if (inspectRecordHref(href)) return;
    const pantherTarget = parsePantherHref(href);
    if (pantherTarget !== null && activeThreadRef !== null) {
      useRightPanelStore.getState().openPanther(activeThreadRef, pantherTarget);
      return;
    }
    void navigate({ href });
  };
  const toggleLink = async () => {
    if (!ref || !activeThreadRef || linking) return;
    if (matches?.length) {
      unlinkItemsFromSession(
        activeThreadRef,
        matches.map((item) => item.id),
      );
      return;
    }
    let links: ReadonlyArray<typeof ref> = refs;
    if (ref.kind === "slack-message") {
      const epoch = titlecatSessionEpoch();
      setLinking(true);
      links = await verifiedSlackLinks(ref.id, epoch).catch(() => []);
      setLinking(false);
      if (
        epoch !== titlecatSessionEpoch() ||
        readMySessions().get(scopedThreadKey(activeThreadRef)) !== activeSession
      )
        return;
      if (!links.length) {
        toastManager.add({ type: "error", title: "Couldn’t verify this Slack message" });
        return;
      }
    }
    linkItemsToSession(activeThreadRef, links, "explicit");
  };
  return (
    <div
      className="@container/item flex max-h-[min(30rem,70dvh)] min-w-0 flex-col gap-2"
      data-agent-hidden=""
    >
      {preview ? (
        <p className="text-xs tabular-nums text-muted-foreground">
          {preview.file
            ? `${preview.size.toLocaleString()} characters · Attached as a text file when you send.`
            : `About ${preview.tokens.toLocaleString()} fresh input tokens if included inline.`}
        </p>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
        <WorkObjectIcon kind={object.kind} className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 basis-16 truncate">{object.source}</span>
        <div className="ms-auto flex min-w-0 flex-wrap items-center gap-1 empty:hidden pointer-coarse:gap-3">
          {!draft &&
          !activeSession?.private &&
          ref !== null &&
          activityItem(ref) &&
          activeThreadRef !== null ? (
            <IconAction
              label={matches?.length ? "Unlink" : "Show activity"}
              disabled={linking}
              aria-busy={linking}
              onClick={() => void toggleLink()}
            >
              {matches?.length ? <Unlink2Icon /> : <Link2Icon />}
            </IconAction>
          ) : null}
          {href !== null ? (
            <IconAction label="Open" tooltip="Open in Panther" onClick={openHref}>
              <ArrowUpRightIcon />
            </IconAction>
          ) : null}
          {external !== null ? (
            <IconAction
              label="Open in its app"
              render={<a href={external} target="_blank" rel="noreferrer" />}
            >
              <ExternalLinkIcon />
            </IconAction>
          ) : null}
        </div>
      </div>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain wrap-anywhere">
        {object.kind === "slack-message" ? null : (
          <p className="font-medium text-sm leading-snug">{object.title}</p>
        )}
        {object.fields && object.fields.length > 0 ? (
          <dl className="grid gap-x-3 gap-y-2 text-xs @xs/item:grid-cols-[fit-content(36%)_minmax(0,1fr)]">
            {object.fields.map((field) => (
              <div key={field.label} className="grid min-w-0 gap-0.5 @xs/item:contents">
                <dt className="text-muted-foreground">{field.label}</dt>
                <dd className="min-w-0 whitespace-pre-wrap">{field.value}</dd>
              </div>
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
    case "shared-mail":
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
        entry.avatarUrl && !use(TeamTranscriptContext) ? (
          <img src={entry.avatarUrl} alt="" className="size-6 shrink-0 rounded-md object-cover" />
        ) : (
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted font-medium text-muted-foreground text-xs">
            {entry.author.charAt(0).toUpperCase()}
          </span>
        )
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {entry.author !== undefined || time !== null ? (
          <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs">
            {entry.author !== undefined ? (
              <span className="font-semibold text-foreground wrap-anywhere">{entry.author}</span>
            ) : null}
            {time !== null ? (
              <time className="text-muted-foreground tabular-nums" dateTime={entry.at}>
                {time}
              </time>
            ) : null}
          </p>
        ) : null}
        <p className="whitespace-pre-wrap text-sm leading-relaxed">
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
        className="text-info-foreground underline underline-offset-2"
      >
        {part.text}
      </a>
    ) : (
      <Fragment key={part.at}>{part.text}</Fragment>
    ),
  );
}
