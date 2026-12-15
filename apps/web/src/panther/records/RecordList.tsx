import {
  ChevronRightIcon,
  FileCheck2Icon,
  FileTextIcon,
  MessageSquareTextIcon,
  SearchIcon,
  WrenchIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { SearchField } from "../ui/SearchField";
import { inspectRecord } from "./recordInspector";
import {
  RECORD_LABELS,
  isRecordSearch,
  recordHref,
  recordId,
  type RecordLocator,
} from "./recordLinks";
import type { RecordSummary } from "./recordsApi";

const icons = {
  commitment: FileCheck2Icon,
  order: SearchIcon,
  document: FileTextIcon,
  feedback: MessageSquareTextIcon,
  "kit-fix": WrenchIcon,
};

export function RecordList({
  records,
  empty,
  hasMore,
  onOpen,
}: {
  readonly records: ReadonlyArray<RecordSummary>;
  readonly empty: string;
  readonly hasMore?: boolean;
  readonly onOpen?: (record: RecordLocator) => void;
}) {
  if (!records.length) return <p className="text-muted-foreground text-sm">{empty}</p>;
  return (
    <div className="@container">
      <ul className="divide-y border-y">
        {records.map((record) => {
          const Icon = icons[record.kind];
          return (
            <li key={recordId(record)}>
              <a
                href={recordHref(record)}
                onClick={(event) => {
                  if (
                    event.button === 0 &&
                    !event.metaKey &&
                    !event.ctrlKey &&
                    !event.shiftKey &&
                    !event.altKey
                  ) {
                    event.preventDefault();
                    (onOpen ?? inspectRecord)({ kind: record.kind, id: record.id });
                  }
                }}
                className="group flex min-h-14 min-w-0 items-center gap-2 px-2 py-3 hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @sm:gap-3 @sm:px-3"
              >
                <Icon
                  aria-hidden
                  className="size-4 shrink-0 self-start mt-0.5 text-muted-foreground @sm:mt-0 @sm:self-center"
                />
                <span className="flex min-w-0 flex-1 flex-col items-start gap-1.5 @sm:flex-row @sm:items-center @sm:gap-3">
                  <span className="flex min-w-0 max-w-full flex-col gap-0.5 @sm:flex-1">
                    <span className="line-clamp-2 font-medium text-sm wrap-anywhere">
                      {record.title}
                    </span>
                    <span className="line-clamp-2 text-muted-foreground text-xs wrap-anywhere">
                      {[RECORD_LABELS[record.kind], record.subtitle].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  {record.status ? (
                    <Badge
                      variant="secondary"
                      className="max-w-full @sm:max-w-2/5"
                      title={record.status}
                    >
                      <span className="truncate">{record.status}</span>
                    </Badge>
                  ) : null}
                </span>
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 text-muted-foreground/70 group-hover:text-foreground"
                />
              </a>
            </li>
          );
        })}
      </ul>
      {hasMore ? (
        <p className="mt-2 text-muted-foreground text-xs">
          Showing the first {records.length} results. Refine your search to see others.
        </p>
      ) : null}
    </div>
  );
}

export function RecordSearch({
  query,
  onSearch,
}: {
  readonly query: string;
  readonly onSearch: (text: string) => void;
}) {
  const [value, setValue] = useState(query);
  const [error, setError] = useState("");
  const helpId = useId();
  return (
    <form
      role="search"
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        const text = value.trim();
        setValue(text);
        if (text && !isRecordSearch(text)) {
          setError(
            /^rec:/i.test(text)
              ? "Use rec: followed by 3 to 64 characters, like rec:123456."
              : "Enter a file number, address or ID between 2 and 100 characters.",
          );
          return;
        }
        onSearch(text);
      }}
    >
      <SearchField
        label="Search company files"
        submitLabel="Search"
        aria-invalid={Boolean(error)}
        aria-describedby={helpId}
        placeholder="File number, address or ID"
        value={value}
        hasQuery={Boolean(query)}
        onClear={() => onSearch("")}
        onValueChange={(next) => {
          setValue(next);
          setError("");
        }}
      />
      {error ? (
        <p id={helpId} role="alert" className="text-destructive-foreground text-sm">
          {error}
        </p>
      ) : (
        <p id={helpId} className="text-muted-foreground text-xs">
          Use <code>rec:123456</code> to find a recording.
        </p>
      )}
    </form>
  );
}
