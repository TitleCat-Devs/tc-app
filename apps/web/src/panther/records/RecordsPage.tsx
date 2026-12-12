import { AuthOrchestrationOperateScope, AuthPreviewOperateScope } from "@t3tools/contracts";
import { ArrowLeftIcon, ExternalLinkIcon, FileSearchIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { useEnvironmentScope } from "../../state/session";
import { ItemAsk } from "../ai/ItemAsk";
import { HomeSection } from "../home/HomeSection";
import {
  usePantherLocation,
  usePantherNavigate,
  usePantherPanelHost,
} from "../panel/pantherRouter";
import { PantherPage, RefreshButton, TitlecatQueryView } from "../PantherPage";
import { openTitlecatBrowserTab } from "../titlecat-site/openTitlecatBrowser";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatQuery } from "../useTitlecatQuery";
import {
  RECORD_LABELS,
  isRecordSearch,
  recordFromQuery,
  recordHref,
  recordId,
  recordLabel,
  recordLocator,
  recordSourceUrl,
  type RecordLocator,
} from "./recordLinks";
import { RecordList, RecordSearch } from "./RecordList";
import { recordItemRef, recordObject } from "./recordObject";
import { getTitlecatRecord, listTitlecatRecords, type TitlecatRecord } from "./recordsApi";
import { TitlecatChromeButton } from "./TitlecatChromeButton";

const REASON = "TitleCat checks your access before showing any file or related record.";

export function RecordsPage() {
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  return <RecordsWorkspace key={epoch} />;
}

function RecordsWorkspace() {
  const { searchParams } = usePantherLocation();
  const navigate = usePantherNavigate();
  // TanStack serializes a numeric string in a Link as JSON, while panel links preserve it as-is.
  const id = searchParams.get("id")?.replace(/^"(\d+)"$/, "$1") ?? null;
  const requested = searchParams.get("q")?.trim() ?? "";
  const hasLocator = searchParams.has("kind") || searchParams.has("id");
  const target = hasLocator
    ? recordLocator(searchParams.get("kind"), id)
    : recordFromQuery(requested);
  const [lastQuery, setLastQuery] = useState(() => (isRecordSearch(requested) ? requested : ""));
  const [related, setRelated] = useState<{ from: RecordLocator; to: string } | null>(null);
  const previous = target && related?.to === recordId(target) ? related.from : null;
  const query = requested ? (isRecordSearch(requested) ? requested : "") : lastQuery;
  const invalid = !target && (hasLocator || (requested && !query));
  const search = (text: string) => {
    const locator = recordFromQuery(text);
    if (locator) {
      void navigate({ href: recordHref(locator) });
      return;
    }
    // Keep typed addresses and file numbers out of browser history and saved panel URLs.
    setLastQuery(text);
    if (hasLocator || requested) void navigate({ to: "/records", replace: true });
  };
  return (
    <PantherPage title="TitleCat records">
      <div
        key={target ? recordId(target) : "search"}
        className="@container min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both"
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-5 px-4 pt-5 pb-12 @lg:px-7">
          {target ? (
            <RecordDetail
              target={target}
              backLabel={
                previous
                  ? `Back to ${recordLabel(previous)}`
                  : lastQuery
                    ? "Back to results"
                    : "Find a record"
              }
              onBack={() => {
                setRelated(null);
                void navigate({ href: previous ? recordHref(previous) : "/records" });
              }}
              onRelated={(record) => {
                setRelated({ from: target, to: recordId(record) });
                void navigate({ href: recordHref(record) });
              }}
            />
          ) : (
            <>
              <h2 className="font-semibold text-lg tracking-tight">Find a TitleCat file</h2>
              <RecordSearch key={query} initial={query} onSearch={search} />
              {invalid ? (
                <p role="alert" className="text-muted-foreground text-sm">
                  This link doesn’t identify a supported TitleCat record.
                </p>
              ) : query ? (
                <SearchResults query={query} reset={() => search("")} />
              ) : (
                <Empty size="compact">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <FileSearchIcon />
                    </EmptyMedia>
                    <EmptyTitle>Inspect a record before sharing</EmptyTitle>
                    <EmptyDescription>
                      Open a commitment, order, recording, feedback review or Kit fix. Choose the
                      fields you need to add to your draft.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
            </>
          )}
        </div>
      </div>
    </PantherPage>
  );
}

function SearchResults({ query, reset }: { readonly query: string; readonly reset: () => void }) {
  const page = useTitlecatQuery(`records:${query}`, (signal) =>
    listTitlecatRecords(query, undefined, signal),
  );
  return (
    <HomeSection
      title="Matching records"
      action={
        <>
          <Button size="xs" variant="ghost-muted" onClick={reset}>
            Clear search
          </Button>
          <RefreshButton onClick={page.reload} />
        </>
      }
    >
      <TitlecatQueryView state={page} reason={REASON}>
        {({ records, hasMore }) => (
          <RecordList
            records={records}
            hasMore={hasMore}
            empty="No matching records are visible to you."
          />
        )}
      </TitlecatQueryView>
    </HomeSection>
  );
}

export function RecordDetail({
  target,
  backLabel,
  onBack,
  onRelated,
}: {
  readonly target: RecordLocator;
  readonly backLabel: string;
  readonly onBack: () => void;
  readonly onRelated: (record: RecordLocator) => void;
}) {
  const result = useTitlecatQuery(recordId(target), (signal) => getTitlecatRecord(target, signal));
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <Button size="xs" variant="ghost-muted" onClick={onBack}>
          <ArrowLeftIcon />
          {backLabel}
        </Button>
        <RefreshButton onClick={result.reload} />
      </div>
      <TitlecatQueryView state={result} reason={REASON}>
        {(record) => <RecordContent record={record} onRelated={onRelated} />}
      </TitlecatQueryView>
    </>
  );
}

function RecordContent({
  record,
  onRelated,
}: {
  readonly record: TitlecatRecord;
  readonly onRelated: (record: RecordLocator) => void;
}) {
  const host = usePantherPanelHost();
  const environmentId = host?.threadRef.environmentId ?? null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canPreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const canAttach = !host || canOperate;
  const source = recordSourceUrl(record);
  const ref = recordItemRef(record);
  const [selected, setSelected] = useState<ReadonlySet<number> | null>(null);
  const details =
    selected || !record.details?.length
      ? [
          { label: "Title", value: record.title },
          ...(record.subtitle
            ? [
                {
                  label: record.kind === "commitment" ? "Property" : "Summary",
                  value: record.subtitle,
                },
              ]
            : []),
          ...(record.status ? [{ label: "Status", value: record.status }] : []),
          ...(record.details ?? []),
        ]
      : record.details;
  const excerpt = selected ? details.filter((_, index) => selected.has(index)) : undefined;
  return (
    <>
      <header className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
          <span>{RECORD_LABELS[record.kind]}</span>
          {record.status ? <Badge variant="secondary">{record.status}</Badge> : null}
          <div className="ms-auto flex flex-wrap items-center gap-1 empty:hidden">
            {source ? (
              <Button
                size="xs"
                variant="ghost-muted"
                {...(host && canPreview
                  ? { onClick: () => openTitlecatBrowserTab(host.threadRef, { url: source }) }
                  : { render: <a href={source} target="_blank" rel="noreferrer" /> })}
              >
                Open in TitleCat <ExternalLinkIcon />
              </Button>
            ) : null}
            <TitlecatChromeButton record={record} />
          </div>
        </div>
        <h2 className="font-semibold text-xl tracking-tight wrap-anywhere">{record.title}</h2>
        {record.subtitle ? (
          <p className="text-muted-foreground text-sm wrap-anywhere">{record.subtitle}</p>
        ) : null}
      </header>
      {canAttach ? (
        <ItemAsk
          links={[ref]}
          noun={excerpt ? "selection" : "record"}
          disabled={excerpt?.length === 0}
          loadObjects={() => Promise.resolve([recordObject(record, excerpt)])}
        />
      ) : null}
      <HomeSection
        title={selected ? `Selected fields (${selected.size})` : "File details"}
        action={
          canAttach ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => setSelected(selected ? null : new Set())}
            >
              {selected ? "Cancel selection" : "Choose fields"}
            </Button>
          ) : null
        }
      >
        {selected ? (
          <p className="text-muted-foreground text-xs">
            Your draft will include the selected fields and a link back to this record.
          </p>
        ) : null}
        <dl className="divide-y border-y text-sm">
          {details.map((field, index) => (
            <div
              key={field.label}
              className="grid gap-1 py-2.5 @sm:grid-cols-[minmax(7rem,32%)_1fr] @sm:gap-4"
            >
              <dt className="flex items-start gap-2 text-muted-foreground">
                {selected ? (
                  <Checkbox
                    aria-label={`Include ${field.label}`}
                    checked={selected.has(index)}
                    onCheckedChange={(checked) => {
                      const next = new Set(selected);
                      if (checked) next.add(index);
                      else next.delete(index);
                      setSelected(next);
                    }}
                  />
                ) : null}
                {field.label}
              </dt>
              <dd className="whitespace-pre-wrap wrap-anywhere">{field.value}</dd>
            </div>
          ))}
        </dl>
      </HomeSection>
      {record.related?.length ? (
        <HomeSection title="Related records">
          <RecordList records={record.related} empty="" onOpen={onRelated} />
        </HomeSection>
      ) : null}
    </>
  );
}
