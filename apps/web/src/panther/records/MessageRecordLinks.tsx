import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
import { FileSearchIcon } from "lucide-react";
import { lazy, Suspense, useId, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { messageRecords } from "./messageRecords";
import { recordId, recordLabel, type RecordLocator } from "./recordLinks";

const RecordDetail = lazy(async () => ({ default: (await import("./RecordDetail")).RecordDetail }));

type Source = "email" | "issue" | "activity" | "comment";

export function MessageRecordLinks({
  source,
  text,
  sourceUrl,
  records = messageRecords(text, sourceUrl),
}: {
  readonly source: Source;
  readonly text?: string | null | undefined;
  readonly sourceUrl?: string | null | undefined;
  readonly records?: ReadonlyArray<RecordLocator>;
}) {
  if (!records.length) return null;
  return <RecordActions key={records.map(recordId).join("/")} records={records} source={source} />;
}

function RecordActions({
  records,
  source,
}: {
  readonly records: ReadonlyArray<RecordLocator>;
  readonly source: Source;
}) {
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  const [selection, setSelection] = useState<{
    readonly epoch: number;
    readonly root: string;
    readonly target: RecordLocator;
  } | null>(null);
  const active = selection?.epoch === epoch ? selection : null;
  const trigger = useRef<HTMLButtonElement | null>(null);
  const regionId = useId();
  const region = useRef<HTMLElement>(null);
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? records : records.slice(0, 2);
  return (
    <div className="flex min-w-0 flex-col gap-2 whitespace-normal text-start" data-agent-hidden="">
      <Toolbar
        aria-label="TitleCat records"
        className="flex flex-wrap items-center gap-1.5 pointer-coarse:gap-y-4"
      >
        {visible.map((target) => {
          const root = recordId(target);
          const selected = active?.root === root;
          return (
            <ToolbarButton
              key={root}
              render={
                <Button
                  size="xs-multiline"
                  variant={selected ? "secondary" : "outline"}
                  className="max-w-full"
                />
              }
              aria-expanded={selected}
              aria-controls={selected ? regionId : undefined}
              aria-label={`Inspect ${recordLabel(target)}`}
              onClick={(event) => {
                trigger.current = event.currentTarget;
                setSelection(selected ? null : { epoch, root, target });
              }}
            >
              <FileSearchIcon aria-hidden />
              <span className="min-w-0 wrap-anywhere">{recordLabel(target)}</span>
            </ToolbarButton>
          );
        })}
        {records.length > 2 ? (
          <ToolbarButton
            render={<Button size="xs" variant="ghost-muted" />}
            aria-expanded={showAll}
            onClick={() => {
              if (
                showAll &&
                active &&
                !records.slice(0, 2).some((item) => recordId(item) === active.root)
              )
                setSelection(null);
              setShowAll(!showAll);
            }}
          >
            {showAll ? "Show fewer" : `+${records.length - 2} more`}
          </ToolbarButton>
        ) : null}
      </Toolbar>
      {active ? (
        <section
          ref={region}
          id={regionId}
          aria-label={recordLabel(active.target)}
          className="@container flex min-w-0 flex-col gap-4 rounded-xl border bg-background p-3 @sm:p-4"
        >
          <Suspense fallback={<Spinner size="sm" tone="muted" />}>
            <RecordDetail
              key={recordId(active.target)}
              target={active.target}
              scope={region}
              backLabel={`Back to ${source}`}
              onBack={() => {
                setSelection(null);
                trigger.current?.focus();
              }}
              onRelated={(target) => setSelection({ ...active, target })}
            />
          </Suspense>
        </section>
      ) : null}
    </div>
  );
}
