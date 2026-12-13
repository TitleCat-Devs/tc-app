import { AuthOrchestrationOperateScope, AuthPreviewOperateScope } from "@t3tools/contracts";
import { ArrowLeftIcon, ExternalLinkIcon, ListChecksIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { cn } from "../../lib/utils";
import { useEnvironmentScope } from "../../state/session";
import { ItemAsk } from "../ai/ItemAsk";
import { HomeSection } from "../home/HomeSection";
import { usePantherPanelHost } from "../panel/pantherRouter";
import type { AttachmentTarget } from "../panel/useAddItemsToThread";
import { RefreshButton, TitlecatQueryView } from "../PantherPage";
import { supportsWorkBrowser } from "../panel/pantherSurface";
import { useWorkspacePanelRef } from "../panel/workspaceNavigation";
import { openTitlecatBrowserTab } from "../titlecat-site/openTitlecatBrowser";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { recordId, recordLabel, recordSourceUrl, type RecordLocator } from "./recordLinks";
import { RecordList } from "./RecordList";
import { recordItemRef, recordObject } from "./recordObject";
import { getTitlecatRecord, type TitlecatRecord } from "./recordsApi";
import { TitlecatChromeButton } from "./TitlecatChromeButton";

const REASON = "TitleCat checks your access before showing any file or related record.";

interface InspectorActions {
  readonly composer: AttachmentTarget | undefined;
  readonly close: () => void;
}

export function RecordDetail({
  target,
  backLabel,
  onBack,
  onRelated,
  inspector,
}: {
  readonly inspector?: InspectorActions | undefined;
  readonly target: RecordLocator;
  readonly backLabel: string | null;
  readonly onBack: () => void;
  readonly onRelated: (record: RecordLocator) => void;
}) {
  const result = useTitlecatQuery(recordId(target), (signal) => getTitlecatRecord(target, signal));
  return (
    <>
      <div className={cn("flex items-center justify-between gap-2", inspector && "pe-8")}>
        {backLabel ? (
          <Button size="sm-multiline" variant="ghost-muted" onClick={onBack}>
            <ArrowLeftIcon />
            {backLabel}
          </Button>
        ) : (
          <span className="text-muted-foreground text-sm">TitleCat</span>
        )}
        <RefreshButton onClick={result.reload} />
      </div>
      <TitlecatQueryView state={result} reason={REASON}>
        {(record) => <RecordContent record={record} onRelated={onRelated} inspector={inspector} />}
      </TitlecatQueryView>
    </>
  );
}

function RecordContent({
  record,
  onRelated,
  inspector,
}: {
  readonly inspector?: InspectorActions | undefined;
  readonly record: TitlecatRecord;
  readonly onRelated: (record: RecordLocator) => void;
}) {
  const host = usePantherPanelHost();
  const panel = useWorkspacePanelRef();
  const environmentId = panel?.environmentId ?? null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canPreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const canAttach = !(host?.threadRef ?? inspector?.composer) || canOperate;
  const source = recordSourceUrl(record);
  const ref = recordItemRef(record);
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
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
  const fields = new Map(
    details.map((field) => [JSON.stringify([field.label, field.value]), field]),
  );
  const excerpt = selected
    ? [...fields].filter(([key]) => selected.has(key)).map(([, field]) => field)
    : undefined;
  return (
    <div className="@container/record flex min-w-0 flex-col gap-4">
      <header className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
          <span className="font-medium">{recordLabel(record)}</span>
          {record.status ? <Badge variant="secondary">{record.status}</Badge> : null}
          <div className="flex flex-wrap items-center gap-1 empty:hidden @md/record:ms-auto">
            {source ? (
              <Button
                size="xs"
                variant="ghost-muted"
                {...(panel && (canPreview || supportsWorkBrowser())
                  ? {
                      onClick: () => {
                        openTitlecatBrowserTab(panel, { url: source });
                        inspector?.close();
                      },
                    }
                  : { render: <a href={source} target="_blank" rel="noreferrer" /> })}
              >
                Open in TitleCat <ExternalLinkIcon />
              </Button>
            ) : null}
            <TitlecatChromeButton record={record} />
          </div>
        </div>
        <h2 className="font-semibold text-xl tracking-tight wrap-anywhere @lg/record:text-2xl">
          {record.title}
        </h2>
        {record.subtitle ? (
          <p className="text-muted-foreground text-sm leading-relaxed wrap-anywhere">
            {record.subtitle}
          </p>
        ) : null}
      </header>
      {canAttach ? (
        <div
          className={cn(
            "flex flex-wrap items-center gap-2",
            selected && "sticky top-0 z-10 border-b bg-background py-2",
          )}
        >
          <ItemAsk
            composer={inspector?.composer}
            onAdded={inspector?.close}
            links={[ref]}
            primary
            noun={excerpt ? "selection" : "record"}
            disabled={excerpt?.length === 0}
            loadObjects={() => Promise.resolve([recordObject(record, excerpt)])}
          />
          <Button
            size="sm"
            variant="ghost-muted"
            onClick={() => setSelected(selected ? null : new Set())}
          >
            {selected ? (
              "Cancel selection"
            ) : (
              <>
                <ListChecksIcon /> Choose fields
              </>
            )}
          </Button>
        </div>
      ) : null}
      <div
        className={cn(
          "mt-1 grid min-w-0 gap-6",
          record.related?.length &&
            "@4xl/record:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] @4xl/record:gap-10",
        )}
      >
        <HomeSection title={excerpt ? `Selected fields (${excerpt.length})` : "File details"}>
          {selected ? (
            <p className="text-muted-foreground text-xs" role="status">
              Your draft will include the selected fields and a link back to this record.
            </p>
          ) : null}
          <dl className="@container/details divide-y border-y text-sm">
            {[...fields].map(([key, field]) => (
              <div
                key={key}
                className={cn(
                  "grid min-w-0 gap-1 py-3 @sm/details:grid-cols-[minmax(7rem,32%)_1fr] @sm/details:gap-4",
                  selected?.has(key) && "bg-info/5",
                )}
              >
                <dt className="min-w-0 text-muted-foreground wrap-anywhere">
                  {selected ? (
                    <label className="flex cursor-pointer items-start gap-2 font-medium hover:text-foreground">
                      <Checkbox
                        aria-label={`Include ${field.label}`}
                        checked={selected.has(key)}
                        onCheckedChange={(checked) => {
                          const next = new Set(selected);
                          if (checked) next.add(key);
                          else next.delete(key);
                          setSelected(next);
                        }}
                      />
                      {field.label}
                    </label>
                  ) : (
                    field.label
                  )}
                </dt>
                <dd className="min-w-0 whitespace-pre-wrap leading-relaxed wrap-anywhere">
                  {field.value}
                </dd>
              </div>
            ))}
          </dl>
        </HomeSection>
        {record.related?.length ? (
          <HomeSection title="Related records" description={record.related.length}>
            <RecordList records={record.related} empty="" onOpen={onRelated} />
          </HomeSection>
        ) : null}
      </div>
    </div>
  );
}
