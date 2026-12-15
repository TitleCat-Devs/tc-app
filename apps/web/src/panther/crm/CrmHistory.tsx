import * as Equal from "effect/Equal";
import {
  CalendarIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  MailIcon,
  NotebookPenIcon,
  NotebookTextIcon,
  SendIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { PageControls } from "../ui/PageControls";
import { IconAction } from "../ui/IconAction";
import { cn } from "../../lib/utils";
import { ItemAsk } from "../ai/ItemAsk";
import { hasGranolaBridge } from "../granola/granola";
import { workObject } from "../objects/workObject";
import { PantherLink } from "../panel/pantherRouter";
import { TitlecatQueryView } from "../PantherPage";
import { ActivityMailContent } from "../mail/SharedBodyContent";
import { MessageRecordLinks } from "../records/MessageRecordLinks";
import { SegmentedControl, SegmentedControlItem } from "../ui/SegmentedControl";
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
import { CRM_ROW_CLASS, CrmEmpty, CrmList, CrmSearchForm, formatDay } from "./CrmParts";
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

function activityLabel(activity: CrmActivity, includeTime = true) {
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
        : includeTime && Number.isFinite(date.getTime())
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
    <details
      className="group/activity min-w-0 flex-1"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary
        className={cn(CRM_ROW_CLASS, "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}
      >
        {children}
        <ChevronDownIcon
          aria-hidden
          className={cn("size-4 shrink-0 text-muted-foreground", open && "rotate-180")}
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
  multiple,
}: {
  readonly activity: CrmActivity;
  readonly part: "notes" | "transcript";
  readonly noun: string;
  readonly multiple: boolean;
}) {
  return (
    <ItemAsk
      noun={noun}
      presentation={multiple ? "choice" : "action"}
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
    getActivity(activityId, signal, "html"),
  );
  return (
    <div className="flex min-w-0 flex-col gap-3 px-1 pt-1 pb-5 @lg/list:ps-9">
      <TitlecatQueryView state={detail}>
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
              {kind === "email" ? (
                <ActivityMailContent activity={activity} />
              ) : (
                <>
                  <MessageRecordLinks
                    source="activity"
                    text={body}
                    sourceUrl={activity.sourceUrl}
                  />
                  {body ? (
                    <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">
                      {body}
                    </p>
                  ) : !transcript ? (
                    <p className="text-muted-foreground text-sm">No notes are available.</p>
                  ) : null}
                </>
              )}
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
                        multiple={!!body}
                        noun={fullTranscript(activity) ? "full transcript" : "available transcript"}
                      />
                    ) : null}
                    {body ? (
                      <ActivityAttachment
                        activity={activity}
                        part="notes"
                        multiple={kind === "meeting" && !!transcript}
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
                  <IconAction
                    label="Open in Granola"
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
                    <NotebookTextIcon />
                  </IconAction>
                ) : null}
              </div>
            </>
          );
        }}
      </TitlecatQueryView>
    </div>
  );
}

function MeetingText({ text, label }: { readonly text: string; readonly label: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer rounded-sm py-1 font-medium text-sm outline-ring hover:text-info-foreground focus-visible:outline-2">
        {label}
      </summary>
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
  showTime,
}: {
  readonly activity: CrmActivity;
  readonly companyId?: string | undefined;
  readonly showTime: boolean;
}) {
  const body = activitySummary(activity);
  const thread = activity.kind === "email" ? activity.threadId : null;
  const restricted = activity.visibility === "metadata";
  const outbound =
    !restricted && activity.kind === "email" && activity.data.direction === "outbound";
  const Icon = outbound ? SendIcon : (ICONS[activity.kind] ?? NotebookPenIcon);
  const date = new Date(activity.occurredAt);
  const label = activityLabel(activity, !showTime);
  const allDay =
    activity.kind === "meeting" &&
    (activity.data.allDay === true || activity.data.all_day === true);
  const title = restricted
    ? "Shared metadata only"
    : activity.subject || (activity.kind === "note" ? body : null) || "(No subject)";
  const content = (
    <>
      <Icon
        aria-hidden
        className={cn(
          "size-4 shrink-0 self-start",
          !restricted && activity.kind === "email" && !outbound
            ? "text-info-foreground"
            : "text-muted-foreground",
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-start gap-2 text-muted-foreground text-xs">
          <span className="min-w-0 flex-1 truncate font-medium">
            {label}
            {!restricted && activity.data.hasTranscript ? " · Transcript" : null}
          </span>
          {showTime && (allDay || restricted) ? null : (
            <time
              dateTime={activity.occurredAt}
              aria-label={date.toLocaleString()}

              className="shrink-0 tabular-nums"
            >
              {showTime && Number.isFinite(date.getTime())
                ? meetingTime.format(date)
                : formatDay(activity.occurredAt)}
            </time>
          )}
        </span>
        <span
          className={cn(
            "line-clamp-2 wrap-anywhere font-medium text-sm",
            title !== body && "group-open/activity:line-clamp-none",
          )}
        >
          {title}
        </span>
        {body && title !== body ? (
          <span className="line-clamp-2 wrap-anywhere text-muted-foreground text-sm group-open/activity:hidden @2xl/list:line-clamp-1">
            {body}
          </span>
        ) : null}
      </span>
    </>
  );

  if (restricted)
    return (
      <li className="flex items-center gap-2.5 py-2.5 ps-1 pe-8 @lg/list:ps-2 @lg/list:pe-9">
        {content}
      </li>
    );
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
          <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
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
  byDay = false,
}: {
  readonly activities: ReadonlyArray<CrmActivity>;
  readonly companyId?: string | undefined;
  readonly empty: string;
  readonly byDay?: boolean;
}) {
  if (activities.length === 0) return <CrmEmpty>{empty}</CrmEmpty>;
  const days = new Map<string, CrmActivity[]>();
  for (const activity of activities) {
    const day = byDay ? (formatDay(activity.occurredAt) ?? "Date unknown") : "";
    const entries = days.get(day);
    if (entries) entries.push(activity);
    else days.set(day, [activity]);
  }
  return Array.from(days, ([day, entries]) => (
    <div key={day} className="min-w-0">
      {day ? <h3 className="pb-2 pt-1 font-semibold text-sm">{day}</h3> : null}
      <CrmList>
        {entries.map((activity) => (
          <ActivityRow
            key={activity.id}
            activity={activity}
            companyId={companyId}
            showTime={byDay}
          />
        ))}
      </CrmList>
    </div>
  ));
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
        byDay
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
      <PageControls
        page={page}
        hasMore={Boolean(data.pagination?.hasMore && page < 1000)}
        onPage={(next) => onChange({ ...search, page: next })}
      />
    </>
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-x-4 gap-y-2 @3xl/crm:flex-row @3xl/crm:items-center">
        <CrmSearchForm
          initial={q ?? ""}
          label="Search emails, notes and transcripts"
          placeholder="Search history"
          onSearch={(query) => onChange({ kind, q: query || undefined })}
        />
        <SegmentedControl
          aria-label="Filter history"
          className="w-fit"
          value={kind}
          onValueChange={(next) => {
            if (next !== null) onChange({ kind: next, q });
          }}
        >
          {Object.entries(HISTORY_KINDS).map(([value, label]) => (
            <SegmentedControlItem key={value} value={value} className="@max-sm/crm:px-1">
              {label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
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
  return <TitlecatQueryView state={result}>{children}</TitlecatQueryView>;
}
