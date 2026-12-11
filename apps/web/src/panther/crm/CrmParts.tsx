import { Link } from "@tanstack/react-router";
import {
  CalendarIcon,
  CircleAlertIcon,
  MailIcon,
  MinusIcon,
  NotebookPenIcon,
  SignalHighIcon,
  SignalLowIcon,
  SignalMediumIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { cn, isMacPlatform } from "../../lib/utils";
import type { BriefItem } from "../ai/briefStore";
import { ItemAsk } from "../ai/ItemAsk";
import { ItemBrief } from "../ai/ItemBrief";
import type { ItemRef } from "../links/itemRef";
import { crmIssueItem, crmPersonItem } from "../selection/items";
import { SelectableListItem } from "../selection/useSelectable";
import type { WorkObject } from "../objects/workObject";
import type { CrmActivity, CrmIssue, CrmIssueState, CrmPerson } from "./crmApi";
import { addressText, PRIORITY_NAMES } from "./crmModel";

export const CRM_REASON = "Issues and CRM records come from TitleCat.";

export const SUBMIT_SHORTCUT =
  typeof navigator !== "undefined" && isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+↵";

const dayFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const dayYearFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

/** "Mar 4", or "Mar 4, 2025" outside the current year. A bare `YYYY-MM-DD` is a local date. */
export function formatDay(value: string | null | undefined) {
  if (!value) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00`) : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return (date.getFullYear() === new Date().getFullYear() ? dayFormat : dayYearFormat).format(date);
}

/** The scrolling body of a CRM page: one column across the page, no in-page sidebar. */
export function CrmPageBody({ children }: { readonly children: ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 pt-6 pb-12 sm:px-8">
        {children}
      </div>
    </div>
  );
}

/** The AI brief and scoped ask box on a record view. */
export function AssistantSlot({
  item,
  links,
  loadObjects,
}: {
  readonly item: BriefItem;
  readonly links?: ReadonlyArray<ItemRef>;
  /** What a question's session carries: the record as a work object. */
  readonly loadObjects: () => Promise<ReadonlyArray<WorkObject>>;
}) {
  return (
    <div className="flex flex-col gap-3">
      <ItemBrief item={item} />
      <ItemAsk item={item} loadObjects={loadObjects} {...(links === undefined ? {} : { links })} />
    </div>
  );
}

export function CrmEmpty({ children }: { readonly children: ReactNode }) {
  return (
    <p className="rounded-xl border bg-card px-4 py-6 text-center text-muted-foreground text-sm">
      {children}
    </p>
  );
}

export function StateDot({ state }: { readonly state: CrmIssueState }) {
  const closed = state.type === "completed" || state.type === "canceled";
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-2.5 shrink-0 rounded-full border-2 border-muted-foreground",
        closed && "bg-muted-foreground",
      )}
      // The CRM stores each workflow state's color.
      style={
        state.color
          ? { borderColor: state.color, ...(closed ? { backgroundColor: state.color } : {}) }
          : undefined
      }
    />
  );
}

const PRIORITY_ICONS: ReadonlyArray<LucideIcon> = [
  MinusIcon,
  CircleAlertIcon,
  SignalHighIcon,
  SignalMediumIcon,
  SignalLowIcon,
];

export function PriorityIcon({
  priority,
  className,
}: {
  readonly priority: number;
  readonly className?: string;
}) {
  const Icon = PRIORITY_ICONS[priority] ?? MinusIcon;
  return (
    <Icon
      aria-label={PRIORITY_NAMES[priority] ?? PRIORITY_NAMES[0]}
      className={cn("size-3.5 shrink-0", priority === 1 && "text-warning", className)}
    />
  );
}

export const CRM_ROW_CLASS =
  "flex items-center gap-3 px-4 py-2 outline-ring hover:bg-accent/40 focus-visible:-outline-offset-2 focus-visible:outline-2";

export function CrmList({ children }: { readonly children: ReactNode }) {
  return (
    <ul className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card shadow-xs/5">
      {children}
    </ul>
  );
}

/** One issue in a list; `detail` is a short second line such as its companies. */
function IssueRow({
  issue,
  detail,
}: {
  readonly issue: CrmIssue;
  readonly detail?: string | undefined;
}) {
  const due = formatDay(issue.dueDate);
  return (
    <SelectableListItem
      itemKey={`crm-issue:${issue.id}`}
      build={() => crmIssueItem(issue, detail ? [{ name: detail }] : [])}
    >
      <Link to="/crm/issues/$issueId" params={{ issueId: issue.id }} className={CRM_ROW_CLASS}>
        <PriorityIcon priority={issue.priority} className="text-muted-foreground" />
        <span className="w-16 shrink-0 truncate text-muted-foreground text-xs tabular-nums">
          {issue.identifier}
        </span>
        <StateDot state={issue.state} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{issue.title}</span>
          {detail ? (
            <span className="block truncate text-muted-foreground text-xs">{detail}</span>
          ) : null}
        </span>
        {due ? (
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{due}</span>
        ) : null}
        <span className="hidden w-28 shrink-0 truncate text-end text-muted-foreground text-xs sm:block">
          {issue.assignee?.name ?? issue.assignee?.email ?? "Unassigned"}
        </span>
      </Link>
    </SelectableListItem>
  );
}

export function IssueList({
  issues,
  empty,
}: {
  readonly issues: ReadonlyArray<
    CrmIssue & { readonly companies?: ReadonlyArray<{ readonly name: string }> }
  >;
  readonly empty: string;
}) {
  if (issues.length === 0) return <CrmEmpty>{empty}</CrmEmpty>;
  return (
    <CrmList>
      {issues.map((issue) => (
        <IssueRow
          key={issue.id}
          issue={issue}
          detail={issue.companies?.map((company) => company.name).join(", ")}
        />
      ))}
    </CrmList>
  );
}

export function PersonRow({ person }: { readonly person: CrmPerson }) {
  const detail = [person.title, person.email].filter(Boolean).join(" · ");
  return (
    <SelectableListItem itemKey={`crm-person:${person.id}`} build={() => crmPersonItem(person)}>
      <Link to="/crm/people/$personId" params={{ personId: person.id }} className={CRM_ROW_CLASS}>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{person.name || person.email}</span>
          {detail ? (
            <span className="block truncate text-muted-foreground text-xs">{detail}</span>
          ) : null}
        </span>
      </Link>
    </SelectableListItem>
  );
}

const ACTIVITY_ICONS: Readonly<Record<string, LucideIcon>> = {
  email: MailIcon,
  meeting: CalendarIcon,
};

/** Recent emails, meetings and notes; an email opens its thread in the reader. */
export function ActivityList({
  activities,
  empty,
}: {
  readonly activities: ReadonlyArray<CrmActivity>;
  readonly empty: string;
}) {
  if (activities.length === 0) return <CrmEmpty>{empty}</CrmEmpty>;
  return (
    <CrmList>
      {activities.map((activity) => {
        const Icon = ACTIVITY_ICONS[activity.kind] ?? NotebookPenIcon;
        const detail =
          activity.kind === "email"
            ? addressText(activity.data.from)
            : (activity.data.summary ?? activity.data.text ?? null);
        const body = (
          <>
            <Icon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{activity.subject || "(no subject)"}</span>
              {detail ? (
                <span className="block truncate text-muted-foreground text-xs">{detail}</span>
              ) : null}
            </span>
            <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
              {formatDay(activity.occurredAt)}
            </span>
          </>
        );
        return (
          <li key={activity.id}>
            {activity.kind === "email" && activity.threadId ? (
              <Link
                to="/crm/threads/$threadId"
                params={{ threadId: activity.threadId }}
                className={CRM_ROW_CLASS}
              >
                {body}
              </Link>
            ) : (
              <div className="flex items-center gap-3 px-4 py-2">{body}</div>
            )}
          </li>
        );
      })}
    </CrmList>
  );
}

/** A labelled fact on a record, e.g. "Stage · Customer". */
export function Fact({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="truncate text-sm">{children}</dd>
    </div>
  );
}
