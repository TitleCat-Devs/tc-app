import {
  ChevronRightIcon,
  FileCheck2Icon,
  FileTextIcon,
  MessageSquareTextIcon,
  SearchIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { PantherLink } from "../panel/pantherRouter";
import {
  RECORD_LABELS,
  isRecordSearch,
  recordFromQuery,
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
              <PantherLink
                to="/records"
                search={{ kind: record.kind, id: record.id }}
                onClick={(event) => {
                  if (
                    onOpen &&
                    event.button === 0 &&
                    !event.metaKey &&
                    !event.ctrlKey &&
                    !event.shiftKey &&
                    !event.altKey
                  ) {
                    event.preventDefault();
                    onOpen({ kind: record.kind, id: record.id });
                  }
                }}
                className="group flex min-h-14 min-w-0 items-center gap-2 px-1 py-3 hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @sm:gap-3 @sm:px-2"
              >
                <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="line-clamp-2 font-medium text-sm wrap-anywhere">
                    {record.title}
                  </span>
                  <span className="line-clamp-2 text-muted-foreground text-xs wrap-anywhere">
                    {[RECORD_LABELS[record.kind], record.subtitle].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {record.status ? (
                  <Badge variant="secondary" className="hidden max-w-32 @sm:inline-flex">
                    <span className="truncate">{record.status}</span>
                  </Badge>
                ) : null}
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 text-muted-foreground/70 group-hover:text-foreground"
                />
              </PantherLink>
            </li>
          );
        })}
      </ul>
      {hasMore ? (
        <p className="mt-2 text-muted-foreground text-xs">
          Showing the first {records.length} records. Enter a more specific search to narrow the
          results.
        </p>
      ) : null}
    </div>
  );
}

export function RecordSearch({
  initial = "",
  company = false,
  onSearch,
}: {
  readonly initial?: string;
  readonly company?: boolean;
  readonly onSearch: (text: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState("");
  return (
    <form
      role="search"
      className="@container/search flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const text = value.trim();
        if (!text && company) return onSearch("");
        const locator = company ? null : recordFromQuery(text);
        if (!locator && !isRecordSearch(text)) {
          setError(
            /^rec:/i.test(text)
              ? "Enter the full reception number after rec: using 3 to 64 characters."
              : company
                ? "Enter a file number, address or ID between 2 and 100 characters."
                : "Enter a file number, address or ID, or paste a supported TitleCat link.",
          );
          return;
        }
        if (locator) setValue("");
        onSearch(text);
      }}
    >
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <Input
            type="search"
            autoComplete="off"
            aria-label={company ? "Search company files" : "Search TitleCat records"}
            aria-invalid={Boolean(error)}
            placeholder={
              company ? "File number, address or ID" : "File number, address, ID or TitleCat link"
            }
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setError("");
            }}
          />
        </div>
        <Button type="submit" aria-label="Search" variant={company ? "outline" : "default"}>
          <SearchIcon />
          <span className="hidden @sm/search:inline">Search</span>
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-destructive-foreground text-sm">
          {error}
        </p>
      ) : (
        <p className="text-muted-foreground text-xs">
          Search by street number and name, or use <code>rec:123456</code> for a recording.
        </p>
      )}
    </form>
  );
}
