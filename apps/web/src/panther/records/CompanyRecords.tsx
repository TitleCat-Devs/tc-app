import { useState, useSyncExternalStore } from "react";

import { Button } from "../../components/ui/button";
import { HomeSection } from "../home/HomeSection";
import { PantherLink } from "../panel/pantherRouter";
import { RefreshButton, TitlecatQueryView } from "../PantherPage";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useSharedTitlecatQuery } from "../useTitlecatQuery";
import { RecordList, RecordSearch } from "./RecordList";
import { listTitlecatRecords } from "./recordsApi";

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
  const page = useSharedTitlecatQuery(`volatile:company-records:${companyId}:${query}`, (signal) =>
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
            className="text-muted-foreground text-xs hover:text-foreground hover:underline"
          >
            All files
          </PantherLink>
        ) : (
          <>
            {query ? (
              <Button size="xs" variant="ghost-muted" onClick={() => setQuery("")}>
                Clear search
              </Button>
            ) : null}
            <RefreshButton onClick={page.reload} />
          </>
        )
      }
    >
      {!compact ? <RecordSearch key={query} initial={query} company onSearch={setQuery} /> : null}
      {compact && page.status === "loading" ? (
        <p role="status" className="text-muted-foreground text-sm">
          Loading files…
        </p>
      ) : page.status === "error" ? (
        <div className="flex items-center gap-2 text-muted-foreground text-sm" role="alert">
          {page.message}
          <Button size="xs" variant="outline" onClick={page.reload}>
            Retry
          </Button>
        </div>
      ) : (
        <TitlecatQueryView
          state={page}
          reason="Sign in to view the files you can access for this company."
        >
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
