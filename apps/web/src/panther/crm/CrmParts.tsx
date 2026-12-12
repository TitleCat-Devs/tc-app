import {
  ArrowRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  FilePenLineIcon,
  HourglassIcon,
  MinusIcon,
  SearchIcon,
  SignalHighIcon,
  SignalLowIcon,
  SignalMediumIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn, isMacPlatform } from "../../lib/utils";
import { ItemPresence } from "../links/ItemPresence";
import { PantherLink, usePantherLocation, usePantherPanelHost } from "../panel/pantherRouter";
import { PageSidebarToggleButton, PantherPage } from "../PantherPage";
import { ContactEmail } from "./ContactEmail";
import type { CrmIssue, CrmIssueState, CrmPerson, CrmTaskDraft } from "./crmApi";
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
        className="@container/crm min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
      >
        <div className="mx-auto flex w-full max-w-[74rem] flex-col gap-4 px-3 pt-3 pb-12 @sm/crm:px-4 @lg/crm:px-6 @lg/crm:pt-5 @3xl/crm:gap-5 @3xl/crm:px-8">
          {embedded ? (
            <div className="flex items-center gap-2">
              <PageSidebarToggleButton label="CRM navigation" />
              <h1 className="min-w-0 flex-1 wrap-anywhere font-semibold text-lg leading-tight tracking-tight">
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
    <p className="border-t border-border/70 py-4 wrap-anywhere text-muted-foreground text-sm">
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
      className={cn("size-4 shrink-0", className, priority === 1 && "text-warning-foreground")}
    />
  );
}

export const CRM_ROW_CLASS =
  "flex min-h-11 items-center gap-2.5 rounded-md px-1 py-2.5 outline-ring hover:bg-accent/70 focus-visible:-outline-offset-2 focus-visible:outline-2 @lg/list:px-2";

export const CRM_LINK_CLASS =
  "inline-flex min-h-7 items-center gap-1 rounded-sm text-sm font-medium text-info-foreground underline-offset-2 outline-ring hover:underline focus-visible:outline-2";

export function CrmList({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <ul
      className={cn(
        "@container/list flex min-w-0 flex-col divide-y divide-border/70 border-t border-border/70",
        className,
      )}
    >
      {children}
    </ul>
  );
}

type ListedIssue = CrmIssue & {
  readonly companies?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly drafts?: ReadonlyArray<Partial<CrmTaskDraft>>;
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
  const context =
    issue.companies
      ?.filter((company) => company.id !== companyId)
      .map((company) => company.name)
      .join(", ") || issue.project?.name;
  const drafts = issue.drafts?.filter((draft) => draft.status?.toLowerCase() === "draft");
  const checkBack = waiting && formatDay(issue.checkpointAt);
  const draft = drafts?.length === 1 ? drafts[0] : undefined;
  return (
    <li className="col-span-full flex min-w-0 items-center hover:bg-accent/70 @3xl/list:grid @3xl/list:grid-cols-subgrid">
      <PantherLink
        to="/crm/issues/$issueId"
        params={{ issueId: issue.id }}
        className="flex min-h-14 min-w-0 flex-1 items-start gap-2 rounded-md px-1 py-2.5 text-muted-foreground text-xs outline-ring focus-visible:-outline-offset-2 focus-visible:outline-2 @lg/list:px-2 @3xl/list:items-center @3xl/list:gap-4"
      >
        <PriorityIcon priority={issue.priority} className="mt-0.5 @3xl/list:mt-0" />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 @3xl/list:flex-nowrap @3xl/list:gap-4">
          <span className="contents @3xl/list:flex @3xl/list:min-w-0 @3xl/list:flex-1 @3xl/list:flex-col @3xl/list:gap-1">
            <span className="line-clamp-2 w-full wrap-anywhere font-medium text-foreground text-sm">
              {issue.title}
            </span>
            <span className="flex min-w-0 max-w-full items-center gap-2">
              <span className="truncate tabular-nums">{issue.identifier}</span>
              {context ? <span className="truncate">{context}</span> : null}
              {drafts?.length && !draft?.id ? (
                <span className="shrink-0 text-info-foreground">
                  {drafts.length === 1 ? "Draft" : `${drafts.length} drafts`}
                </span>
              ) : null}
            </span>
            {waiting ? (
              <span className="order-last flex w-full items-start gap-1.5 text-foreground">
                <HourglassIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="line-clamp-2 wrap-anywhere">
                  Waiting on {waiting}
                  {checkBack ? (
                    <>
                      {" "}
                      · <span className="whitespace-nowrap">Check back {checkBack}</span>
                    </>
                  ) : null}
                </span>
              </span>
            ) : null}
          </span>
          <span className="inline-flex min-w-0 items-center gap-1.5 @3xl/list:w-28 @3xl/list:shrink-0">
            <StateDot state={issue.state} />
            <span className="truncate">{issue.state.name ?? "No status"}</span>
          </span>
          <span className="truncate @3xl/list:w-28 @3xl/list:shrink-0">{assignee}</span>
          <span
            className={cn(
              "text-end tabular-nums @3xl/list:w-32 @3xl/list:shrink-0",
              !due && "hidden @3xl/list:block",
              overdue && "font-medium text-warning-foreground",
            )}
          >
            {due ? (
              <>
                {overdue ? "Overdue " : "Due "}
                {due === today ? "today" : formatDay(due)}
              </>
            ) : null}
          </span>
        </span>
      </PantherLink>
      {draft?.id ? (
        <SharedTooltipTrigger
          label={`Review draft · ${draft.subject || issue.title}`}
          render={
            <PantherLink
              to="/crm/drafts/$draftId"
              params={{ draftId: draft.id }}
              aria-label={`Review draft · ${draft.subject || issue.title}`}
              className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md px-2 font-medium text-info-foreground text-xs outline-ring hover:bg-accent focus-visible:outline-2"
            />
          }
        >
          <FilePenLineIcon aria-hidden className="size-4" />
          <span className="hidden @sm/list:inline">Review draft</span>
          <span className="@sm/list:hidden">Draft</span>
        </SharedTooltipTrigger>
      ) : null}
      <ItemPresence
        itemId={`crm-issue:${issue.id}`}
        compact
        className="col-start-3 shrink-0 pe-1"
      />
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
    <CrmList className="grid grid-cols-[minmax(0,1fr)_auto_auto]">
      {issues.map((issue) => (
        <IssueRow key={issue.id} issue={issue} today={today} companyId={companyId} />
      ))}
    </CrmList>
  );
}

export function PersonRow({ person }: { readonly person: CrmPerson }) {
  const email = person.email.trim() || person.emails?.find((value) => value.trim())?.trim();
  return (
    <li className="flex items-center">
      <PantherLink
        to="/crm/people/$personId"
        params={{ personId: person.id }}
        className={cn(CRM_ROW_CLASS, "min-w-0 flex-1")}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="wrap-anywhere font-medium text-sm">
              {person.name || email || "Unnamed contact"}
            </span>
            {person.title ? (
              <span className="wrap-anywhere text-muted-foreground text-xs">{person.title}</span>
            ) : null}
          </span>
          {person.name && email ? (
            <span className="wrap-anywhere text-muted-foreground text-xs">{email}</span>
          ) : null}
        </span>
      </PantherLink>
      {email ? <ContactEmail key={email} email={email} compact /> : null}
    </li>
  );
}

/** Searches on submit, so typing doesn't send a request per keystroke. */
export function CrmSearchForm({
  initial,
  label,
  placeholder = label,
  maxLength = 160,
  onSearch,
}: {
  readonly initial: string;
  readonly label: string;
  readonly placeholder?: string;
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
      <InputGroup size="lg">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          key={initial}
          name="q"
          type="search"
          maxLength={maxLength}
          defaultValue={initial}
          placeholder={placeholder}
          aria-label={label}
        />
        <InputGroupAddon align="inline-end">
          {initial ? (
            <Button
              size="icon-sm"
              type="button"
              variant="ghost-muted"
              aria-label="Clear search"
              onClick={() => onSearch("")}
            >
              <XIcon />
            </Button>
          ) : null}
          <Button size="icon-sm" type="submit" variant="ghost-muted" aria-label="Search">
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
      <Button size="sm" variant="ghost" disabled={page === 1} onClick={() => onPage(page - 1)}>
        <ChevronLeftIcon />
        Previous
      </Button>
      <span className="text-muted-foreground text-xs tabular-nums" aria-live="polite">
        Page {page}
      </span>
      <Button size="sm" variant="ghost" disabled={!hasMore} onClick={() => onPage(page + 1)}>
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
      <dd className="wrap-anywhere font-medium text-sm tabular-nums">{children}</dd>
    </div>
  );
}
