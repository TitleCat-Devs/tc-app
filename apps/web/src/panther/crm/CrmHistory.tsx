import * as Equal from "effect/Equal";
import {
  CalendarIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  MailIcon,
  NotebookPenIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { ItemAsk } from "../ai/ItemAsk";
import { hasGranolaBridge } from "../granola/granola";
import { workObject } from "../objects/workObject";
import { PantherLink } from "../panel/pantherRouter";
import { TitlecatQueryView } from "../PantherPage";
import { MessageRecordLinks } from "../records/MessageRecordLinks";
import { useTitlecatQuery } from "../useTitlecatQuery";
import {
  getActivity,
  getCompanyTimeline,
  getPerson,
  type CrmActivity,
  type CrmCompany,
  type CrmPerson,
} from "./crmApi";
import { addressText, HISTORY_KINDS, timelineFilters, type CrmCompanySearch } from "./crmModel";
import {
  CRM_REASON,
  CRM_ROW_CLASS,
  CrmEmpty,
  CrmList,
  CrmPagination,
  CrmSearchForm,
  formatDay,
} from "./CrmParts";
import { NewIssueButton } from "./NewIssueButton";

const meetingTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

const ICONS: Readonly<Record<string, LucideIcon>> = {
  email: MailIcon,
  meeting: CalendarIcon,
};

export function addressList(value: CrmActivity["data"]["to"]) {
  if (!value) return null;
  if (typeof value === "string") return value;
  return value.map(addressText).filter(Boolean).join(", ") || null;
}

function activitySummary(activity: CrmActivity) {
  if (activity.visibility === "metadata") return null;
  const { data } = activity;
  const details = [data.summary, data.text, data.notes, data.description];
  return details.find((text) => text?.trim())?.trim() || null;
}

function activityLabel(activity: CrmActivity) {
  const { data, kind, source, visibility } = activity;
  if (visibility === "metadata") return "Details hidden";
  let label = data.author || "Note";
  if (kind === "meeting") {
    const canceled =
      data.cancelled === true ||
      data.canceled === true ||
      data.isCanceled === true ||
      (typeof data.status === "string" && /^cancell?ed$/i.test(data.status));
    const date = new Date(activity.occurredAt);
    const when =
      data.allDay === true || data.all_day === true
        ? "All day"
        : Number.isFinite(date.getTime())
          ? meetingTime.format(date)
          : null;
    label = [canceled && "Canceled", source?.includes("granola") ? "Granola" : "Meeting", when]
      .filter(Boolean)
      .join(" · ");
  }
  if (kind === "email") {
    const from = addressText(data.from);
    const to = addressList(data.to);
    label = data.direction === "outbound" && to ? `To ${to}` : from ? `From ${from}` : "Email";
  }
  return [visibility === "support" && "Support", visibility === "private" && "Private", label]
    .filter(Boolean)
    .join(" · ");
}

export function ActivityDisclosure({
  activityId,
  companyId,
  children,
  allowIssue = true,
}: {
  readonly activityId: string;
  readonly companyId?: string | undefined;
  readonly children: ReactNode;
  readonly allowIssue?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className="min-w-0 flex-1" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary
        className={cn(CRM_ROW_CLASS, "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}
      >
        {children}
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-180")}
        />
      </summary>
      {open ? (
        <ActivityDetails activityId={activityId} companyId={companyId} allowIssue={allowIssue} />
      ) : null}
    </details>
  );
}

function fullTranscript({ data }: CrmActivity) {
  const state = data.transcript_state;
  const flags = [data.transcriptComplete, data.transcript_complete];
  return (
    !data.truncated &&
    !flags.includes(false) &&
    (state === "complete" || (state == null && flags.includes(true)))
  );
}

function activityObject(activity: CrmActivity, part: "notes" | "transcript") {
  if (activity.visibility !== "staff") return null;
  const transcript = part === "transcript";
  const meeting = activity.kind === "meeting";
  const body = transcript ? activity.data.transcript : activitySummary(activity);
  if (!body?.trim() || (transcript && !meeting)) return null;
  const notes = activity.data.notes?.trim();
  const kind = meeting ? "meeting" : activity.kind === "email" ? "email" : "note";
  const title = activity.subject || activityLabel(activity);
  return workObject({
    kind: "crm-activity",
    title: transcript ? `Transcript · ${title}` : title,
    ref: null,
    body:
      !transcript && meeting && notes && notes !== body
        ? [body, "Notes", notes].join("\n\n")
        : body,
    details: {
      source: `CRM ${kind}`,
      at: activity.occurredAt,
      complete: true,
      ...(transcript && !fullTranscript(activity)
        ? { fields: [{ label: "Coverage", value: "This CRM transcript may be incomplete." }] }
        : {}),
    },
  });
}

function ActivityAttachment({
  activity,
  part,
  noun,
}: {
  readonly activity: CrmActivity;
  readonly part: "notes" | "transcript";
  readonly noun: string;
}) {
  return (
    <ItemAsk
      noun={noun}
      loadObjects={async (signal) => {
        const fresh = await getActivity(activity.id, signal);
        const item = activityObject(fresh, part);
        if (
          fresh.id !== activity.id ||
          !item ||
          !Equal.equals(item, activityObject(activity, part))
        ) {
          throw new Error("The shared activity changed.");
        }
        return [item];
      }}
    />
  );
}

function ActivityDetails({
  activityId,
  companyId,
  allowIssue,
}: {
  readonly activityId: string;
  readonly companyId: string | undefined;
  readonly allowIssue: boolean;
}) {
  const detail = useTitlecatQuery(`crm-activity:${activityId}`, (signal) =>
    getActivity(activityId, signal),
  );
  return (
    <div className="flex flex-col gap-3 px-4 pt-1 pb-4 @lg/list:ps-11">
      <TitlecatQueryView state={detail} reason={CRM_REASON}>
        {(activity) => {
          if (activity.visibility === "metadata") {
            return (
              <p className="text-muted-foreground text-sm">Only the date and type are shared.</p>
            );
          }
          const body = activitySummary(activity);
          const attendees = addressList(activity.data.attendees);
          const transcript = activity.data.transcript?.trim();
          const notes = activity.data.notes?.trim();
          const note = activity.sourceUrl?.match(
            /^https:\/\/notes\.granola\.ai\/d\/(not_[A-Za-z0-9]{14}|[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})\/?$/,
          )?.[1];
          const kind =
            activity.kind === "meeting" ? "meeting" : activity.kind === "email" ? "email" : "note";
          return (
            <>
              {attendees ? (
                <p className="wrap-anywhere text-muted-foreground text-xs">With {attendees}</p>
              ) : null}
              <MessageRecordLinks source="activity" text={body} sourceUrl={activity.sourceUrl} />
              {body ? (
                <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">{body}</p>
              ) : !transcript ? (
                <p className="text-muted-foreground text-sm">No notes are available.</p>
              ) : null}
              {notes && notes !== body ? <MeetingText label="Notes" text={notes} /> : null}
              {transcript ? <MeetingText label="Transcript" text={transcript} /> : null}
              {kind === "meeting" && transcript && !fullTranscript(activity) ? (
                <p className="text-muted-foreground text-xs">
                  This CRM transcript may be incomplete.
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                {activity.visibility === "staff" ? (
                  <>
                    {kind === "meeting" && transcript ? (
                      <ActivityAttachment
                        activity={activity}
                        part="transcript"
                        noun={fullTranscript(activity) ? "full transcript" : "available transcript"}
                      />
                    ) : null}
                    {body ? (
                      <ActivityAttachment
                        activity={activity}
                        part="notes"
                        noun={kind === "meeting" ? "meeting notes" : kind}
                      />
                    ) : null}
                    {allowIssue ? (
                      <NewIssueButton
                        source={{
                          sourceActivityId: activity.id,
                          ...(companyId ? { companyId } : {}),
                        }}
                        linkedTo={`this ${kind}`}
                      />
                    ) : null}
                  </>
                ) : null}
                {note ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    render={
                      note.startsWith("not_") && hasGranolaBridge() ? (
                        <PantherLink to="/granola" search={{ note }} />
                      ) : (
                        <a
                          href={`https://notes.granola.ai/d/${note}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        />
                      )
                    }
                  >
                    Open in Granola
                  </Button>
                ) : null}
              </div>
            </>
          );
        }}
      </TitlecatQueryView>
      {detail.status === "error" ? (
        <div>
          <Button size="xs" variant="outline" onClick={detail.reload}>
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function MeetingText({ text, label }: { readonly text: string; readonly label: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm">{label}</summary>
      {expanded ? (
        <p className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">
          {text}
        </p>
      ) : null}
    </details>
  );
}

function ActivityRow({
  activity,
  companyId,
}: {
  readonly activity: CrmActivity;
  readonly companyId?: string | undefined;
}) {
  const Icon = ICONS[activity.kind] ?? NotebookPenIcon;
  const body = activitySummary(activity);
  const thread = activity.kind === "email" ? activity.threadId : null;
  const restricted = activity.visibility === "metadata";
  const label = activityLabel(activity);
  const title = restricted
    ? "Shared metadata only"
    : activity.subject || (activity.kind === "note" ? body : null) || "(No subject)";
  const content = (
    <>
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{title}</span>
        <span className="block truncate text-muted-foreground text-xs">
          {label}
          {activity.data.hasTranscript ? " · Transcript" : null}
          {body && title !== body ? ` · ${body}` : null}
        </span>
      </span>
      <time
        dateTime={activity.occurredAt}
        aria-label={new Date(activity.occurredAt).toLocaleString()}
        className="shrink-0 text-muted-foreground text-xs tabular-nums"
      >
        {formatDay(activity.occurredAt)}
      </time>
    </>
  );

  if (restricted) return <li className="flex items-center gap-3 px-4 py-2">{content}</li>;
  return (
    <li className="flex min-w-0 items-center">
      {thread ? (
        <PantherLink
          {...(activity.visibility === "support"
            ? { to: "/mail", search: { mailbox: "support", thread } }
            : { to: "/crm/threads/$threadId", params: { threadId: thread } })}
          className={cn(CRM_ROW_CLASS, "min-w-0 flex-1")}
        >
          {content}
          <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </PantherLink>
      ) : (
        <ActivityDisclosure activityId={activity.id} companyId={companyId}>
          {content}
        </ActivityDisclosure>
      )}
    </li>
  );
}

export function ActivityList({
  activities,
  companyId,
  empty,
}: {
  readonly activities: ReadonlyArray<CrmActivity>;
  readonly companyId?: string | undefined;
  readonly empty: string;
}) {
  if (activities.length === 0) return <CrmEmpty>{empty}</CrmEmpty>;
  return (
    <CrmList>
      {activities.map((activity) => (
        <ActivityRow key={activity.id} activity={activity} companyId={companyId} />
      ))}
    </CrmList>
  );
}

interface Timeline {
  readonly activities: ReadonlyArray<CrmActivity>;
  readonly pagination?: { readonly page: number; readonly hasMore: boolean };
}
type HistoryTarget =
  | { readonly company: CrmCompany; readonly person?: never }
  | { readonly person: CrmPerson; readonly company?: never };

export function HistoryBrowser({
  target,
  initial,
  search,
  onChange,
}: {
  readonly target: HistoryTarget;
  readonly initial: Timeline;
  readonly search: CrmCompanySearch;
  readonly onChange: (search: CrmCompanySearch) => void;
}) {
  const { q, kind = "all", page = 1 } = search;
  const filtered = Boolean(q || kind !== "all" || page !== 1);
  const results = (data: Timeline) => (
    <>
      <ActivityList
        activities={data.activities}
        companyId={target.company?.id ?? target.person?.companyId ?? undefined}
        empty={
          q
            ? "No activity matched your search."
            : kind === "upcoming"
              ? "No meetings in the next 60 days."
              : "No activity to show."
        }
      />
      <CrmPagination
        page={page}
        hasMore={Boolean(data.pagination?.hasMore && page < 1000)}
        onPage={(next) => onChange({ ...search, page: next })}
      />
    </>
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <CrmSearchForm
          initial={q ?? ""}
          label="Search emails, notes and transcripts"
          onSearch={(query) => onChange({ kind, q: query || undefined })}
        />
        {q ? (
          <Button size="xs" variant="ghost-muted" onClick={() => onChange({ kind })}>
            Clear search
          </Button>
        ) : null}
      </div>
      <div role="group" aria-label="Filter history" className="flex flex-wrap gap-1">
        {Object.entries(HISTORY_KINDS).map(([value, label]) => (
          <Button
            key={value}
            size="sm-pill"
            variant={kind === value ? "secondary" : "ghost-muted"}
            aria-pressed={kind === value}
            onClick={() => onChange({ kind: value as keyof typeof HISTORY_KINDS, q })}
          >
            {label}
          </Button>
        ))}
      </div>
      {filtered ? (
        <FilteredHistory target={target} search={search}>
          {results}
        </FilteredHistory>
      ) : (
        results(initial)
      )}
    </div>
  );
}

function FilteredHistory({
  target,
  search,
  children,
}: {
  readonly target: HistoryTarget;
  readonly search: CrmCompanySearch;
  readonly children: (data: Timeline) => ReactNode;
}) {
  const filters = timelineFilters(search);
  const key = target.company ? `company:${target.company.id}` : `person:${target.person.id}`;
  const result = useTitlecatQuery(
    `crm-history:${key}:${search.page ?? 1}:${JSON.stringify(filters)}`,
    async (signal) => {
      const data = target.company
        ? await getCompanyTimeline(target.company.id, signal, search.page, filters)
        : await getPerson(target.person.id, signal, search.page, filters);
      return {
        activities: data.activities,
        ...(data.pagination ? { pagination: data.pagination } : {}),
      };
    },
  );
  return (
    <TitlecatQueryView state={result} reason={CRM_REASON}>
      {children}
    </TitlecatQueryView>
  );
}
