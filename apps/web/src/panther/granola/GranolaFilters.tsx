import { SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { readCollection, type NotesQuery } from "./granola";
import { GranolaPages } from "./GranolaQuery";

type Collection = { readonly id: string; readonly name: string };
export interface Filters {
  readonly participant: string;
  readonly after: string;
  readonly before: string;
  readonly folder: Collection | null;
  readonly space: Collection | null;
}

export const NO_FILTERS: Filters = {
  participant: "",
  after: "",
  before: "",
  folder: null,
  space: null,
};

export function notesQuery(search: string, transcripts: boolean, filters: Filters): NotesQuery {
  const { participant, after, before, folder, space } = filters;
  return {
    type: "notes",
    ...(search ? { search } : {}),
    ...(transcripts ? { transcripts } : {}),
    ...(participant ? { participant } : {}),
    ...(after ? { after: new Date(`${after}T00:00:00`).toISOString() } : {}),
    ...(before ? { before: new Date(`${before}T23:59:59.999`).toISOString() } : {}),
    ...(!transcripts && folder ? { folderId: folder.id } : {}),
    ...(!transcripts && space ? { spaceId: space.id } : {}),
  };
}

function CollectionSelect({
  type,
  value,
  onChange,
}: {
  readonly type: "spaces" | "folders";
  readonly value: Collection | null;
  readonly onChange: (item: Collection | null) => void;
}) {
  const label = type === "folders" ? "Folder" : "Space";
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label className="font-medium text-sm" htmlFor={id}>
        {label}
      </label>
      <GranolaPages load={(cursor) => readCollection(type, cursor)}>
        {(pages, more) => {
          const items = pages.flatMap((page) => page.items);
          if (value && !items.some((item) => item.id === value.id)) items.unshift(value);
          return (
            <>
              <Select
                value={value?.id ?? ""}
                onValueChange={(next) => onChange(items.find((item) => item.id === next) ?? null)}
              >
                <SelectTrigger id={id} disabled={items.length === 0}>
                  <SelectValue>{value?.name ?? `All ${type}`}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="">All {type}</SelectItem>
                  {items.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {more}
            </>
          );
        }}
      </GranolaPages>
    </div>
  );
}

export function GranolaFilters({
  value,
  transcripts,
  onChange,
}: {
  readonly value: Filters;
  readonly transcripts: boolean;
  readonly onChange: (next: Filters) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const formId = useId();
  const active = Object.values(value).filter(Boolean).length;
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (next) setDraft(value);
  };
  return (
    <>
      <SharedTooltipTrigger
        label="Filter meetings"
        render={
          <Button variant={active ? "secondary" : "ghost-muted"} onClick={() => changeOpen(true)} />
        }
      >
        <SlidersHorizontalIcon aria-hidden />
        <span className="@max-[22rem]/list:sr-only">Filters</span>
        {active ? <span className="tabular-nums">{active}</span> : null}
      </SharedTooltipTrigger>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>Filter meetings</DialogTitle>
            <DialogDescription>Filter by who was invited or when you met.</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <form
              id={formId}
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                onChange({ ...draft, participant: draft.participant.trim() });
                setOpen(false);
              }}
            >
              <label className="flex flex-col gap-1 font-medium text-sm">
                Participant
                <Input
                  value={draft.participant}
                  maxLength={200}
                  placeholder="Name, email or domain"
                  onChange={(event) => setDraft({ ...draft, participant: event.target.value })}
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex min-w-0 flex-col gap-1 font-medium text-sm">
                  From
                  <Input
                    type="date"
                    nativeInput
                    value={draft.after}
                    max={draft.before || "9999-12-31"}
                    onChange={(event) => setDraft({ ...draft, after: event.target.value })}
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 font-medium text-sm">
                  Through
                  <Input
                    type="date"
                    nativeInput
                    value={draft.before}
                    min={draft.after}
                    max="9999-12-31"
                    onChange={(event) => setDraft({ ...draft, before: event.target.value })}
                  />
                </label>
                {open && !transcripts && (
                  <>
                    <CollectionSelect
                      type="spaces"
                      value={draft.space}
                      onChange={(space) => setDraft({ ...draft, space })}
                    />
                    <CollectionSelect
                      type="folders"
                      value={draft.folder}
                      onChange={(folder) => setDraft({ ...draft, folder })}
                    />
                  </>
                )}
              </div>
            </form>
          </DialogPanel>
          <DialogFooter>
            <Button
              size="sm"
              variant="ghost"
              className="sm:mr-auto"
              onClick={() => setDraft(NO_FILTERS)}
            >
              Clear filters
            </Button>
            <Button size="sm" variant="outline" onClick={() => changeOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" type="submit" form={formId}>
              Apply filters
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function ActiveFilters({
  value,
  onChange,
}: {
  readonly value: Filters;
  readonly onChange: (next: Filters) => void;
}) {
  if (!Object.values(value).some(Boolean)) return null;
  return (
    <div className="flex min-w-0 flex-wrap gap-1">
      {(Object.keys(value) as (keyof Filters)[]).map((field) => {
        const filter = value[field];
        if (!filter) return null;
        const name = typeof filter === "string" ? filter : filter.name;
        const label =
          field === "after" ? `From ${name}` : field === "before" ? `Through ${name}` : name;
        return (
          <Button
            size="xs"
            variant="secondary"
            key={field}
            aria-label={`Remove filter ${label}`}
            className="max-w-full"
            onClick={() => onChange({ ...value, [field]: NO_FILTERS[field] })}
          >
            <span className="truncate">{label}</span>
            <XIcon />
          </Button>
        );
      })}
    </div>
  );
}
