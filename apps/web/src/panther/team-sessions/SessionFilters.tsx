import { Radio, RadioGroup } from "@ui-sdk/react/radio";
import {
  ArrowRightLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  NotebookPenIcon,
  UsersRoundIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../../components/ui/combobox";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../../components/ui/menu";
import { PageRefreshButton } from "../PantherPage";
import { PantherLink } from "../panel/pantherRouter";
import { usePeople } from "../people/peopleDirectory";
import { IconAction } from "../ui/IconAction";
import { SearchField } from "../ui/SearchField";
import { SegmentedControl, SegmentedControlItem } from "../ui/SegmentedControl";
import type { TitlecatQueryState } from "../useTitlecatQuery";
import { PersonOption, sessionName } from "./SessionParts";
import {
  archiveTools,
  sessionViews,
  type SessionFilters,
  type SessionSource,
  type SessionView,
} from "./teamSessions";
import { MAX_QUERY } from "./teamSessionsApi";

function OwnerPicker({
  owners,
  selected,
  viewer,
  onSelect,
}: {
  readonly owners: ReadonlySet<string>;
  readonly selected: string;
  readonly viewer: string | undefined;
  readonly onSelect: (owner: string) => void;
}) {
  const people = usePeople();
  const options = [...owners]
    .map((email) => ({
      email,
      name: sessionName(email, people),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const items = [{ email: "", name: "All owners" }, ...options];
  const current = items.find((item) => item.email === selected);
  const label =
    selected && selected === viewer ? "You" : (current?.name ?? sessionName(selected, people));
  return (
    <Combobox
      items={items}
      disabled={!selected && owners.size === 0}
      value={current ?? null}
      itemToStringLabel={(item) => item.name + " " + item.email}
      onValueChange={(item) => {
        if (item) onSelect(item.email);
      }}
      autoHighlight
    >
      <ComboboxTrigger
        render={<Button variant="outline" aria-label={`Filter by owner, ${label}`} />}
      >
        <UsersRoundIcon aria-hidden className="hidden @sm/sessions:block" />
        <span className="max-w-20 truncate @md/sessions:max-w-36">{label}</span>
        <ChevronDownIcon />
      </ComboboxTrigger>
      <ComboboxPopup align="end" className="w-72">
        <ComboboxSearchInput aria-label="Find an owner" placeholder="Find by name or email" />
        <ComboboxEmpty>No matching owners</ComboboxEmpty>
        <ComboboxList>
          {(item: (typeof items)[number]) => (
            <ComboboxItem key={item.email} value={item}>
              {item.email ? (
                <PersonOption email={item.email} name={item.name} mine={item.email === viewer} />
              ) : (
                <>
                  <span className="flex size-8 shrink-0 items-center justify-center">
                    <UsersRoundIcon />
                  </span>
                  <span className="flex-1 text-sm font-medium">{item.name}</span>
                </>
              )}
              {item.email === selected ? <CheckIcon /> : null}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

export function SessionToolbar({
  filters,
  search,
  owners,
  viewer,
  canShare,
  status,
  change,
  refresh,
}: {
  readonly filters: SessionFilters;
  readonly search: string;
  readonly owners: ReadonlySet<string>;
  readonly viewer: string | undefined;
  readonly canShare: boolean;
  readonly status: TitlecatQueryState<unknown>["status"];
  readonly change: (patch: Partial<SessionFilters>) => void;
  readonly refresh: () => void;
}) {
  const [draft, setDraft] = useState({ search, query: search });
  if (draft.search !== search) setDraft({ search, query: search });
  const archive = filters.source !== "panther";
  const showOffer = !archive && (status === "ready" || status === "loading");
  const views: ReadonlyArray<SessionView> = archive
    ? ["all", "mine", "following"]
    : ["all", "live", "mine", "following", "handovers"];
  return (
    <div className="flex flex-col gap-2.5 @2xl/sessions:gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          aria-label="Session source"
          value={archive ? "archive" : "panther"}
          onValueChange={(next) => {
            if (!next) return;
            change({
              source: next,
              owner: "",
              view: filters.view === "following" || filters.view === "mine" ? filters.view : "all",
            });
          }}
        >
          <SegmentedControlItem value="panther">
            <span>
              Threads<span className="hidden @xl/sessions:inline"> &amp; checkpoints</span>
            </span>
          </SegmentedControlItem>
          <SegmentedControlItem value="archive">Tool archive</SegmentedControlItem>
        </SegmentedControl>
        <div className="ms-auto flex flex-wrap items-center justify-end gap-1 @max-md/sessions:grow">
          {showOffer ? (
            <Button
              className="@max-md/sessions:me-auto"
              disabled={status === "loading"}
              render={
                status === "ready" ? (
                  <PantherLink to="/sessions" search={{ ...filters, share: "handover" }} />
                ) : undefined
              }
            >
              <ArrowRightLeftIcon /> New handover
            </Button>
          ) : null}
          {canShare ? (
            <IconAction
              label="Share checkpoint"
              render={<PantherLink to="/sessions" search={{ ...filters, share: "1" }} />}
            >
              <NotebookPenIcon />
            </IconAction>
          ) : null}
          <PageRefreshButton onClick={refresh} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <form
          role="search"
          className={
            archive ? "min-w-0 flex-1 basis-full @lg/sessions:basis-40" : "min-w-0 flex-1 basis-32"
          }
          onSubmit={(event) => {
            event.preventDefault();
            if (search === draft.query.trim()) refresh();
            else change({ q: draft.query.trim() });
          }}
        >
          <SearchField
            label="Search sessions"
            placeholder={archive ? "Search archive" : "Search"}
            submitLabel="Search"
            maxLength={MAX_QUERY}
            hasQuery={!!search}
            value={draft.query}
            onValueChange={(query) => setDraft({ search, query })}
            onClear={() => {
              if (search) change({ q: "" });
            }}
          />
        </form>
        {owners.size > 0 || filters.owner || status === "loading" ? (
          <OwnerPicker
            owners={owners}
            selected={filters.view === "mine" ? (viewer ?? "") : filters.owner}
            viewer={viewer}
            onSelect={(owner) =>
              change({ owner, view: filters.view === "mine" ? "all" : filters.view })
            }
          />
        ) : null}
        {filters.source !== "panther" ? (
          <Menu>
            <MenuTrigger render={<Button variant="outline" aria-label="Filter by tool" />}>
              {filters.source === "archive" ? "All tools" : archiveTools[filters.source]}
              <ChevronDownIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuRadioGroup
                value={filters.source}
                onValueChange={(source: SessionSource) => change({ source })}
              >
                <MenuRadioItem value="archive" closeOnClick>
                  All tools
                </MenuRadioItem>
                {Object.entries(archiveTools).map(([key, name]) => (
                  <MenuRadioItem key={key} value={key} closeOnClick>
                    {name}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      <RadioGroup
        className="flex flex-wrap items-center border-b @xs/sessions:gap-x-1 @sm/sessions:gap-x-3"
        aria-label="Filter sessions"
        value={filters.view}
        onValueChange={(view) => {
          if (view) change({ view, owner: view === "mine" ? "" : filters.owner });
        }}
      >
        {views.map((view) => (
          <Radio
            key={view}
            value={view}
            className="-mb-px min-h-10 min-w-10 cursor-pointer border-b-2 border-transparent px-1.5 text-xs font-medium text-muted-foreground outline-ring hover:text-foreground focus-visible:-outline-offset-2 focus-visible:outline-2 data-checked:border-primary data-checked:text-foreground pointer-coarse:min-h-11 @sm/sessions:px-2 @sm/sessions:text-sm"
          >
            {sessionViews[view]}
          </Radio>
        ))}
      </RadioGroup>
      {archive ? (
        <p className="text-muted-foreground text-xs">Read-only archive. Tool calls are excluded.</p>
      ) : null}
    </div>
  );
}
