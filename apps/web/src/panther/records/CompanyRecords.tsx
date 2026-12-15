import { useState, useSyncExternalStore } from "react";

import { Button } from "../../components/ui/button";
import { HomeSection } from "../home/HomeSection";
import { PantherLink } from "../panel/pantherRouter";
import { PageRefreshButton, TitlecatQueryView } from "../PantherPage";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { reloadSharedTitlecatQueries, useSharedTitlecatQuery } from "../useTitlecatQuery";
import { RecordList, RecordSearch } from "./RecordList";
import { listTitlecatRecords } from "./recordsApi";

function recordsKey(companyId: string, query: string) {
  return `volatile:company-records:${companyId}:${query}`;
}

export function reloadCompanyFiles(companyId: string) {
  reloadSharedTitlecatQueries(recordsKey(companyId, ""));
}

interface CompanyRecordsProps {
  readonly companyId: string;
  readonly compact?: boolean;
}

export function CompanyRecords(props: CompanyRecordsProps) {
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  return <CompanyFiles key={`${epoch}:${props.companyId}`} {...props} />;
}

function CompanyFiles({ companyId, compact }: CompanyRecordsProps) {
  const [query, setQuery] = useState("");
  const page = useSharedTitlecatQuery(recordsKey(companyId, query), (signal) =>
    listTitlecatRecords(query, companyId, signal),
  );
  return (
    <HomeSection
      title="TitleCat files"
      action={
        compact ? (
          <PantherLink
            to="/crm/companies/$companyId"
            params={{ companyId }}
            search={{ tab: "files" }}
            className="inline-flex min-h-7 items-center rounded text-muted-foreground text-xs outline-ring hover:text-foreground hover:underline focus-visible:outline-2"
          >
            All files
          </PantherLink>
        ) : (
          <PageRefreshButton onClick={page.reload} />
        )
      }
    >
      {!compact ? <RecordSearch query={query} onSearch={setQuery} /> : null}
      {compact && page.status === "loading" ? (
        <p role="status" className="text-muted-foreground text-sm">
          Loading files…
        </p>
      ) : page.status === "error" ? (
        <div
          className="flex flex-wrap items-center gap-2 text-muted-foreground text-sm"
          role="alert"
        >
          {page.message}
          <Button size="xs" variant="outline" onClick={page.reload}>
            Retry
          </Button>
        </div>
      ) : (
        <TitlecatQueryView state={page}>
          {({ records, hasMore }) => (
            <RecordList
              records={compact ? records.slice(0, 3) : records}
              hasMore={!compact && hasMore}
              empty={
                query
                  ? "No matching files for this company."
                  : "No files are visible for this company."
              }
            />
          )}
        </TitlecatQueryView>
      )}
    </HomeSection>
  );
}
