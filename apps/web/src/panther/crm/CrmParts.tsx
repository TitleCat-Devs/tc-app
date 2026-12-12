import {
  ArrowRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  MinusIcon,
  SearchIcon,
  SignalHighIcon,
  SignalLowIcon,
  SignalMediumIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn, isMacPlatform } from "../../lib/utils";
import { ItemPresence } from "../links/ItemPresence";
import { PantherLink, usePantherLocation, usePantherPanelHost } from "../panel/pantherRouter";
import { PageSidebarToggleButton, PantherPage } from "../PantherPage";
import { ContactEmail } from "./ContactEmail";
import type { CrmIssue, CrmIssueState, CrmPerson } from "./crmApi";
import { isClosedState, localDate, PRIORITY_NAMES } from "./crmModel";
import { CrmSectionNav } from "./CrmSectionNav";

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

/** Shared CRM page shell: page header, in-page CRM navigation sidebar, and scrolling body. */
export function CrmPage({
  title,
  actions,
  children,
}: {
  readonly title: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  const { pathname } = usePantherLocation();
  const embedded = usePantherPanelHost() !== null;
  return (
    <PantherPage
      title={title}
      actions={actions}
      sidebar={<CrmSectionNav />}
      sidebarLabel="CRM navigation"
      sidebarScrollKey="crm"
    >
      <div
        key={pathname}
        className="@container/crm min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both"
      >
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-3 pt-4 pb-12 @lg/crm:px-5 @3xl/crm:px-8 @lg/crm:pt-5">
          {embedded ? (
            <div className="flex items-center gap-2">
              <PageSidebarToggleButton label="CRM navigation" />
              <h1 className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">
                {title}
              </h1>
              {actions ? <div className="flex items-center gap-1">{actions}</div> : null}
            </div>
          ) : null}
          {children}
        </div>
      </div>
    </PantherPage>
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
  const closed = isClosedState(state.type);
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
      className={cn("size-3.5 shrink-0", className, priority === 1 && "text-warning-foreground")}
    />
  );
}

export const CRM_ROW_CLASS =
  "flex items-center gap-3 px-4 py-2 outline-ring hover:bg-accent/40 focus-visible:-outline-offset-2 focus-visible:outline-2";

export function CrmList({ children }: { readonly children: ReactNode }) {
  return (
    <ul className="@container/list flex min-w-0 flex-col divide-y overflow-hidden rounded-xl border bg-card shadow-xs/5">
      {children}
    </ul>
  );
}

type ListedIssue = CrmIssue & {
  readonly companies?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly drafts?: ReadonlyArray<{ readonly status?: string }>;
};

function IssueRow({
  issue,
  today,
  companyId,
}: {
  readonly issue: ListedIssue;
  readonly today: string;
  readonly companyId: string | undefined;
}) {
  const closed = isClosedState(issue.state.type);
  const due = !closed && issue.dueDate;
  const overdue = due && due < today;
  const assignee = issue.assignee?.name ?? issue.assignee?.email ?? "Unassigned";
  const waiting = !closed && issue.waitingFor;
  const context = [
    issue.companies
      ?.filter((company) => company.id !== companyId)
      .map((company) => company.name)
      .join(", ") || issue.project?.name,
    issue.drafts?.some((draft) => draft.status?.toLowerCase() === "draft") && "Draft",
    waiting && `Waiting on ${waiting}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="flex min-w-0 items-center hover:bg-accent/40">
      <PantherLink
        to="/crm/issues/$issueId"
        params={{ issueId: issue.id }}
        className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2.5 outline-ring focus-visible:-outline-offset-2 focus-visible:outline-2 @lg/list:px-4"
      >
        <PriorityIcon priority={issue.priority} className="text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 break-words text-sm @lg/list:line-clamp-1">
            {issue.title}
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
            <span className="tabular-nums">{issue.identifier}</span>
            <span className="inline-flex items-center gap-1">
              <StateDot state={issue.state} />
              {issue.state.name ?? "No status"}
            </span>
            {context ? <span className="min-w-0 truncate">{context}</span> : null}
            <span className="truncate @xl/list:hidden">{assignee}</span>
          </span>
        </span>
        {due ? (
          <span
            className={cn(
              "shrink-0 text-xs tabular-nums",
              overdue ? "text-warning-foreground" : "text-muted-foreground",
            )}
          >
            <span className="hidden @2xl/list:inline">{overdue ? "Overdue · " : "Due "}</span>
            {due === today ? "Today" : formatDay(due)}
          </span>
        ) : null}
        <span className="hidden w-28 shrink-0 truncate text-end text-muted-foreground text-xs @xl/list:block">
          {assignee}
        </span>
      </PantherLink>
      <ItemPresence itemId={`crm-issue:${issue.id}`} compact className="shrink-0 pe-3" />
    </li>
  );
}

export function IssueList({
  issues,
  empty,
  companyId,
}: {
  readonly issues: ReadonlyArray<ListedIssue>;
  readonly companyId?: string | undefined;
  readonly empty: string;
}) {
  const today = localDate(0, new Date(`${useNowMinute()}Z`));
  if (issues.length === 0) return <CrmEmpty>{empty}</CrmEmpty>;
  return (
    <CrmList>
      {issues.map((issue) => (
        <IssueRow key={issue.id} issue={issue} today={today} companyId={companyId} />
      ))}
    </CrmList>
  );
}

export function PersonRow({ person }: { readonly person: CrmPerson }) {
  const email = person.email.trim() || person.emails?.find((value) => value.trim())?.trim();
  const detail = [person.title, person.name ? email : null].filter(Boolean).join(" · ");
  return (
    <li className="flex items-center">
      <PantherLink
        to="/crm/people/$personId"
        params={{ personId: person.id }}
        className={cn(CRM_ROW_CLASS, "min-w-0 flex-1")}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">
            {person.name || email || "Unnamed contact"}
          </span>
          {detail ? (
            <span className="block truncate text-muted-foreground text-xs">{detail}</span>
          ) : null}
        </span>
      </PantherLink>
      {email ? (
        <div className="pe-3">
          <ContactEmail key={email} email={email} compact />
        </div>
      ) : null}
    </li>
  );
}

/** Searches on submit, so typing doesn't send a request per keystroke. */
export function CrmSearchForm({
  initial,
  label,
  maxLength = 160,
  onSearch,
}: {
  readonly initial: string;
  readonly label: string;
  readonly maxLength?: number;
  readonly onSearch: (query: string) => void;
}) {
  return (
    <form
      role="search"
      aria-label={label}
      className="min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(new FormData(event.currentTarget).get("q")?.toString().trim() ?? "");
      }}
    >
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          key={initial}
          name="q"
          type="search"
          maxLength={maxLength}
          defaultValue={initial}
          placeholder={label}
          aria-label={label}
        />
        <InputGroupAddon align="inline-end">
          <Button size="icon-xs" type="submit" variant="ghost-muted" aria-label="Search">
            <ArrowRightIcon />
          </Button>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}

export function CrmPagination({
  page,
  hasMore,
  onPage,
}: {
  readonly page: number;
  readonly hasMore: boolean;
  readonly onPage: (page: number) => void;
}) {
  if (!hasMore && page === 1) return null;
  return (
    <nav aria-label="Pages" className="flex items-center justify-center gap-3">
      <Button size="xs" variant="outline" disabled={page === 1} onClick={() => onPage(page - 1)}>
        <ChevronLeftIcon />
        Previous
      </Button>
      <span className="text-muted-foreground text-xs tabular-nums" aria-live="polite">
        Page {page}
      </span>
      <Button size="xs" variant="outline" disabled={!hasMore} onClick={() => onPage(page + 1)}>
        Next
        <ChevronRightIcon />
      </Button>
    </nav>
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
