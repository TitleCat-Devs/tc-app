import { useState } from "react";

import { Button } from "../../components/ui/button";
import { HomeSection } from "../home/HomeSection";
import { PantherLink } from "../panel/pantherRouter";
import { TitlecatQueryView } from "../PantherPage";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { listTasks } from "./crmApi";
import { CRM_REASON, CrmPagination, CrmSearchForm, IssueList } from "./CrmParts";

const QUEUES = {
  open: "Open",
  waiting: "Waiting",
  drafts: "With drafts",
  settled: "Closed",
} as const;
type Queue = keyof typeof QUEUES;
const PAGE_SIZE = 25;

export function RecordIssues({
  target,
  compact: preview = false,
  revision = 0,
}: {
  readonly target: { readonly company: string } | { readonly person: string };
  readonly compact?: boolean;
  readonly revision?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const compact = preview && !expanded;
  const [view, setView] = useState<Queue>("open");
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const filters = {
    ...target,
    owner: "all" as const,
    view,
    limit: compact ? 4 : PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
    ...(query ? { search: query } : {}),
  };
  const issues = useTitlecatQuery(
    `crm-record-issues:${revision}:${JSON.stringify(filters)}`,
    (signal) => listTasks(filters, signal),
  );
  const counts = issues.status === "ready" ? issues.data.counts : undefined;
  const select = (next: Queue) => {
    setView(next);
    setPage(1);
  };
  return (
    <HomeSection
      title={compact ? "Open issues" : "Issues"}
      description={compact ? counts?.open : undefined}
      action={
        compact && "company" in target ? (
          <PantherLink
            to="/crm/companies/$companyId"
            params={{ companyId: target.company }}
            search={{ tab: "issues" }}
            className="text-muted-foreground text-xs hover:text-foreground hover:underline"
          >
            All issues
          </PantherLink>
        ) : "person" in target && preview ? (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => {
              setExpanded(!expanded);
              select("open");
              setQuery("");
            }}
          >
            {expanded ? "Show fewer" : "All issues"}
          </Button>
        ) : null
      }
    >
      {compact ? null : (
        <>
          <CrmSearchForm
            initial={query}
            label="Search issues and drafts"
            maxLength={240}
            onSearch={(next) => {
              setQuery(next);
              setPage(1);
            }}
          />
          <div role="group" aria-label="Issue filter" className="flex flex-wrap gap-1">
            {Object.entries(QUEUES).map(([key, label]) => (
              <Button
                key={key}
                size="sm-pill"
                variant={view === key ? "secondary" : "ghost-muted"}
                aria-pressed={view === key}
                onClick={() => select(key as Queue)}
              >
                {label}
                {counts?.[key] ? (
                  <span className="text-muted-foreground tabular-nums">{counts[key]}</span>
                ) : null}
              </Button>
            ))}
          </div>
        </>
      )}
      <TitlecatQueryView state={issues} reason={CRM_REASON}>
        {(data) => (
          <>
            <IssueList
              issues={data.items}
              companyId={"company" in target ? target.company : undefined}
              empty={
                query
                  ? "No issues matched your search."
                  : view === "open"
                    ? "No open issues."
                    : "No issues in this view."
              }
            />
            {compact ? null : (
              <CrmPagination page={page} hasMore={data.nextOffset != null} onPage={setPage} />
            )}
          </>
        )}
      </TitlecatQueryView>
      {issues.status === "error" ? (
        <div>
          <Button size="xs" variant="outline" onClick={issues.reload}>
            Retry
          </Button>
        </div>
      ) : null}
    </HomeSection>
  );
}
