import { AuthOrchestrationOperateScope, AuthPreviewOperateScope } from "@t3tools/contracts";
import { ArrowLeftIcon, ExternalLinkIcon, ListChecksIcon } from "lucide-react";
import { useState, type RefObject } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { cn } from "../../lib/utils";
import { useEnvironmentScope } from "../../state/session";
import { ItemAsk } from "../ai/ItemAsk";
import { IconAction } from "../ui/IconAction";
import { HomeSection } from "../home/HomeSection";
import { usePageRefresh } from "../pageShortcuts";
import { usePantherPanelHost } from "../panel/pantherRouter";
import type { AttachmentTarget } from "../panel/useAddItemsToThread";
import { RefreshButton, TitlecatQueryView } from "../PantherPage";
import { supportsWorkBrowser } from "../panel/pantherSurface";
import { useWorkspacePanelRef } from "../panel/workspaceNavigation";
import { openTitlecatBrowserTab } from "../panel/openWorkspaceTab";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { recordId, recordLabel, recordSourceUrl, type RecordLocator } from "./recordLinks";
import { RecordList } from "./RecordList";
import { recordItemRef, recordObject } from "./recordObject";
import { getTitlecatRecord, type TitlecatRecord } from "./recordsApi";
import { TitlecatChromeButton } from "./TitlecatChromeButton";

const fieldList = "@container/details divide-y border-y text-sm";
const fieldRow =
  "grid min-w-0 gap-1 py-3 wrap-anywhere @sm/details:grid-cols-[minmax(7rem,32%)_minmax(0,1fr)] @sm/details:gap-4";

interface InspectorActions {
  readonly composer: AttachmentTarget | undefined;
  readonly close: () => void;
}

export function RecordDetail({
  target,
  scope,
  backLabel,
  onBack,
  onRelated,
  inspector,
}: {
  readonly inspector?: InspectorActions | undefined;
  readonly target: RecordLocator;
  readonly scope: RefObject<HTMLElement | null>;
  readonly backLabel: string | null;
  readonly onBack: () => void;
  readonly onRelated: (record: RecordLocator) => void;
}) {
  const result = useTitlecatQuery(recordId(target), (signal) => getTitlecatRecord(target, signal));
  usePageRefresh(result.reload, scope);
  return (
    <>
      <div
        className={cn(
          "flex shrink-0 items-center justify-between gap-2",
          inspector && "min-h-13 border-b py-2 ps-4 pe-12 sm:min-h-12 sm:ps-6 sm:pe-11",
        )}
      >
        {backLabel ? (
          <Button autoFocus size="sm-multiline" variant="ghost-muted" onClick={onBack}>
            <ArrowLeftIcon />
            {backLabel}
          </Button>
        ) : (
          <span className="font-medium text-sm wrap-anywhere">{recordLabel(target)}</span>
        )}
        <RefreshButton onClick={result.reload} />
      </div>
      <div
        className={cn(
          "min-w-0",
          inspector && "min-h-0 overflow-y-auto overscroll-contain p-4 sm:px-6 sm:pb-6",
        )}
      >
        <TitlecatQueryView state={result}>
          {(record) => (
            <RecordContent
              record={record}
              showLabel={Boolean(backLabel)}
              onRelated={onRelated}
              inspector={inspector}
            />
          )}
        </TitlecatQueryView>
      </div>
    </>
  );
}

function RecordContent({
  record,
  showLabel,
  onRelated,
  inspector,
}: {
  readonly inspector?: InspectorActions | undefined;
  readonly record: TitlecatRecord;
  readonly showLabel: boolean;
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
  const details = selected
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
    : (record.details ?? []);
  const fields = new Map(
    details.map((field) => [JSON.stringify([field.label, field.value]), field]),
  );
  const excerpt = selected
    ? [...fields].filter(([key]) => selected.has(key)).map(([, field]) => field)
    : undefined;
  return (
    <div className="@container/record flex min-w-0 flex-col gap-4">
      <header className="flex min-w-0 flex-col gap-1.5">
        {showLabel ? (
          <span className="font-medium text-muted-foreground text-xs wrap-anywhere">
            {recordLabel(record)}
          </span>
        ) : null}
        <h2 className="font-semibold text-xl leading-snug tracking-tight wrap-anywhere @lg/record:text-2xl">
          {record.title}
        </h2>
        {record.subtitle ? (
          <p className="text-muted-foreground text-sm leading-relaxed wrap-anywhere">
            {record.subtitle}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 empty:hidden">
          {record.status ? (
            <Badge variant="secondary" className="max-w-full" title={record.status}>
              <span className="truncate">{record.status}</span>
            </Badge>
          ) : null}
          <div className="flex flex-wrap items-center gap-1 empty:hidden pointer-coarse:gap-3">
            {source ? (
              <IconAction
                label="Open in TitleCat"
                {...(panel && (canPreview || supportsWorkBrowser())
                  ? {
                      onClick: () => {
                        openTitlecatBrowserTab(panel, { url: source });
                        inspector?.close();
                      },
                    }
                  : { render: <a href={source} target="_blank" rel="noreferrer" /> })}
              >
                <ExternalLinkIcon />
              </IconAction>
            ) : null}
            <TitlecatChromeButton record={record} />
          </div>
        </div>
      </header>
      {canAttach ? (
        <div
          className={cn(
            "flex flex-wrap items-center gap-x-1 gap-y-2 @sm/record:gap-2",
            selected && "sticky z-10 border-b py-3",
            selected &&
              (inspector ? "-top-4 -mx-4 bg-popover px-4 sm:-mx-6 sm:px-6" : "top-0 bg-background"),
          )}
        >
          <ItemAsk
            composer={inspector?.composer}
            onAdded={inspector?.close}
            links={[ref]}
            presentation="primary"
            noun={excerpt ? "selection" : "record"}
            disabled={excerpt?.length === 0}
            loadObjects={() => Promise.resolve([recordObject(record, excerpt)])}
          />
          <Button variant="ghost-muted" onClick={() => setSelected(selected ? null : new Set())}>
            {selected ? (
              <>
                Cancel<span className="sr-only"> selection</span>
              </>
            ) : (
              <>
                <ListChecksIcon /> Choose fields
              </>
            )}
          </Button>
        </div>
      ) : null}
      {fields.size || record.related?.length ? (
        <div
          className={cn(
            "grid min-w-0 gap-6",
            fields.size &&
              record.related?.length &&
              "@4xl/record:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] @4xl/record:gap-10",
          )}
        >
          {fields.size ? (
            <HomeSection
              title="File details"
              description={
                excerpt ? <span role="status">{excerpt.length} selected</span> : undefined
              }
            >
              {selected ? (
                <>
                  <p className="text-muted-foreground text-xs">
                    Only selected fields and a link to this record will be added.
                  </p>
                  <div className={fieldList}>
                    {[...fields].map(([key, field]) => (
                      <label
                        key={key}
                        className={cn(
                          fieldRow,
                          "cursor-pointer scroll-mt-32 px-3 hover:bg-accent/60 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-ring",
                          selected.has(key) && "bg-info/8",
                        )}
                      >
                        <span className="flex items-start gap-2 font-medium text-muted-foreground">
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
                        </span>
                        <span className="whitespace-pre-wrap leading-relaxed @max-sm/details:ps-6.5 sm:@max-sm/details:ps-6">
                          {field.value}
                        </span>
                      </label>
                    ))}
                  </div>
                </>
              ) : (
                <dl className={fieldList}>
                  {[...fields].map(([key, field]) => (
                    <div key={key} className={fieldRow}>
                      <dt className="text-muted-foreground">{field.label}</dt>
                      <dd className="whitespace-pre-wrap leading-relaxed">{field.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </HomeSection>
          ) : null}
          {record.related?.length ? (
            <HomeSection title="Related records" description={record.related.length}>
              <RecordList records={record.related} empty="" onOpen={onRelated} />
            </HomeSection>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
