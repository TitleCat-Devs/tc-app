import {
  ArchiveIcon,
  ArrowRightLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  LockKeyholeIcon,
  MessagesSquareIcon,
  NotebookPenIcon,
  SearchIcon,
  UsersRoundIcon,
  XIcon,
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
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../../components/ui/menu";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { RefreshButton } from "../PantherPage";
import { PantherLink } from "../panel/pantherRouter";
import { usePeople } from "../people/peopleDirectory";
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
        <UsersRoundIcon className="hidden @sm/sessions:block" />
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
  canOffer,
  change,
  refresh,
}: {
  readonly filters: SessionFilters;
  readonly search: string;
  readonly owners: ReadonlySet<string>;
  readonly viewer: string | undefined;
  readonly canShare: boolean;
  readonly canOffer: boolean;
  readonly change: (patch: Partial<SessionFilters>) => void;
  readonly refresh: () => void;
}) {
  const [query, setQuery] = useState(search);
  const archive = filters.source !== "panther";
  const views: ReadonlyArray<SessionView> = archive
    ? ["all", "mine", "following"]
    : ["all", "live", "mine", "following", "handovers"];
  return (
    <div className="flex flex-col gap-2 @2xl/sessions:gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          aria-label="Session source"
          value={[archive ? "archive" : "panther"]}
          onValueChange={([next]) => {
            if (next !== "archive" && next !== "panther") return;
            change({
              source: next,
              owner: "",
              view: filters.view === "following" || filters.view === "mine" ? filters.view : "all",
            });
          }}
        >
          <Toggle value="panther">
            <MessagesSquareIcon />
            <span>
              Threads<span className="hidden @md/sessions:inline"> &amp; checkpoints</span>
            </span>
          </Toggle>
          <Toggle value="archive">
            <ArchiveIcon />
            Tool archive
          </Toggle>
        </ToggleGroup>
        <RefreshButton onClick={refresh} />
        {canShare || canOffer ? (
          <div className="flex basis-full flex-wrap items-center gap-2 @2xl/sessions:ms-auto @2xl/sessions:basis-auto">
            {canOffer ? (
              <Button
                size="sm"
                render={<PantherLink to="/sessions" search={{ ...filters, share: "handover" }} />}
              >
                <ArrowRightLeftIcon className="hidden sm:block" /> New handover
              </Button>
            ) : null}
            {canShare ? (
              <Button
                size="sm"
                variant="outline"
                render={<PantherLink to="/sessions" search={{ ...filters, share: "1" }} />}
              >
                <NotebookPenIcon className="hidden @sm/sessions:block" />
                Share checkpoint
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <form
          role="search"
          className={
            archive ? "min-w-0 flex-1 basis-full @lg/sessions:basis-40" : "min-w-0 flex-1 basis-32"
          }
          onSubmit={(event) => {
            event.preventDefault();
            if (search === query.trim()) refresh();
            else change({ q: query.trim() });
          }}
        >
          <InputGroup>
            <InputGroupAddon>
              <Button type="submit" variant="ghost-muted" size="icon-sm" aria-label="Search">
                <SearchIcon />
              </Button>
            </InputGroupAddon>
            <InputGroupInput
              nativeInput
              type="search"
              aria-label="Search sessions"
              placeholder={archive ? "Search archive" : "Search"}
              autoComplete="off"
              maxLength={MAX_QUERY}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            {query || search ? (
              <InputGroupAddon align="inline-end">
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label="Clear search"
                  onClick={() => {
                    setQuery("");
                    if (search) change({ q: "" });
                  }}
                >
                  <XIcon />
                </Button>
              </InputGroupAddon>
            ) : null}
          </InputGroup>
        </form>
        {owners.size > 0 || filters.owner ? (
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
      <div
        className="flex flex-wrap items-center justify-between gap-x-3 border-b border-border @sm/sessions:justify-start @sm/sessions:gap-x-5"
        role="group"
        aria-label="Filter sessions"
      >
        {views.map((view) => (
          <button
            key={view}
            type="button"
            aria-pressed={filters.view === view}
            className="relative -mb-px flex min-h-10 cursor-pointer before:absolute before:-inset-x-1.5 before:inset-y-0 items-center border-b-2 border-transparent text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:border-info-foreground aria-pressed:text-info-foreground @sm/sessions:text-sm"
            onClick={() => change({ view, owner: view === "mine" ? "" : filters.owner })}
          >
            {sessionViews[view]}
          </button>
        ))}
      </div>
      <div className="flex items-start gap-2 text-muted-foreground text-xs leading-4.5">
        {archive ? (
          <>
            <ArchiveIcon className="size-4 shrink-0" />
            <p>Read-only conversations from Claude, Codex and Cursor. Tool calls are excluded.</p>
          </>
        ) : (
          <>
            <LockKeyholeIcon className="size-4 shrink-0" />
            <p>
              New threads are shared with TitleCat. Choose Private to hide a thread or Public to
              share it again. You can also use{" "}
              <strong className="font-medium text-foreground">/private</strong> or{" "}
              <strong className="font-medium text-foreground">/public</strong> as a standalone
              command.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
