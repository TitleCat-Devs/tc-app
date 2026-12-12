import { useState } from "react";

import { Button } from "../../components/ui/button";
import { TitlecatQueryView } from "../PantherPage";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { listIssues, type CrmIssueFilters } from "./crmApi";
import { CRM_REASON, CrmPagination, IssueList } from "./CrmParts";

export function CrmIssueResults({
  filters,
  empty,
}: {
  readonly filters: CrmIssueFilters;
  readonly empty: string;
}) {
  const [history, setHistory] = useState<string[]>([]);
  const after = history.at(-1);
  const issues = useTitlecatQuery(
    `crm-issues:${JSON.stringify(filters)}:${after ?? ""}`,
    (signal) => listIssues({ ...filters, limit: 50, ...(after ? { after } : {}) }, signal),
  );
  return (
    <>
      <TitlecatQueryView state={issues} reason={CRM_REASON}>
        {(page) => {
          const cursor = page.pageInfo.endCursor;
          return (
            <>
              <IssueList issues={page.nodes} empty={empty} />
              <CrmPagination
                page={history.length + 1}
                hasMore={Boolean(page.pageInfo.hasNextPage && cursor)}
                onPage={(next) => {
                  if (next <= history.length) setHistory(history.slice(0, -1));
                  else if (cursor) setHistory([...history, cursor]);
                }}
              />
            </>
          );
        }}
      </TitlecatQueryView>
      {issues.status === "error" ? (
        <div className="flex items-center justify-center gap-2">
          {history.length ? (
            <Button size="sm" variant="outline" onClick={() => setHistory([])}>
              First page
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={issues.reload}>
            Retry
          </Button>
        </div>
      ) : null}
    </>
  );
}
