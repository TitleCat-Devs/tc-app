import { minuteTick } from "@t3tools/client-runtime/clock";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { Toolbar, ToolbarButton, ToolbarLink } from "@ui-sdk/react/toolbar";
import { CalendarIcon, CheckIcon, ChevronDownIcon, ListFilterIcon } from "lucide-react";
import { useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";

import { Button } from "../../components/ui/button";
import { SearchField } from "../ui/SearchField";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { cn } from "../../lib/utils";
import {
  PantherLink,
  usePantherLocation,
  usePantherNavigate,
  usePantherPanelHost,
} from "../panel/pantherRouter";
import { searchText } from "../panel/searchText";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { PANTHER_PAGE_CONTENT, PantherPage, PageRefreshButton } from "../PantherPage";
import { HomeAutomations } from "./HomeAutomations";
import { reloadHome } from "./homeData";
import { GROUP_TITLES, HOME_VIEWS, isHomeView, type HomeView } from "./homeLogic";
import { HomeActivity, HomeNeeds, HomeTasks, HomeWaiting } from "./HomeQueue";
import { HomeToday } from "./HomeToday";

const paused = () => () => {};

const VIEWS = Object.keys(HOME_VIEWS) as ReadonlyArray<keyof typeof HOME_VIEWS>;
const PRIMARY = ["needs", "running", "waiting"] as const;
const MORE = ["tasks", "activity", "automations"] as const;

export function HomePage() {
  const { searchParams } = usePantherLocation();
  const account = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  const raw = searchParams.get("view");
  const view = isHomeView(raw) ? raw : "needs";
  const initialQuery = searchText(searchParams.get("q"), 200) ?? "";
  return (
    <PantherPage title="Home">
      <HomeWorkspace key={account} view={view} initialQuery={initialQuery} />
    </PantherPage>
  );
}

function HomeWorkspace({
  view,
  initialQuery,
}: {
  readonly view: HomeView;
  readonly initialQuery: string;
}) {
  const host = usePantherPanelHost();
  const visible = useSyncExternalStore(
    subscribeDocumentActivity,
    () => getDocumentActivity().visible,
  );
  const ticking = visible && host?.active !== false;
  const minute = useSyncExternalStore(
    ticking ? minuteTick.subscribe : paused,
    minuteTick.getSnapshot,
  );
  const now = new Date(`${minute}Z`);
  const filterButton = useRef<HTMLButtonElement>(null);
  const route = `${view}:${initialQuery}`;
  const [filter, setFilter] = useState({ route, value: initialQuery || null });
  if (filter.route !== route) setFilter({ route, value: initialQuery || null });
  const filtering = filter.value !== null;
  const query = filter.value ?? "";
  const navigate = usePantherNavigate();
  const label = view === "decision" || view === "replies" ? GROUP_TITLES[view] : HOME_VIEWS[view];
  const toggleFilter = (open: boolean) => {
    setFilter({ route, value: open ? "" : null });
    if (!open && initialQuery) void navigate({ to: "/home", search: { view }, replace: true });
  };

  return (
    <div className="@container/home flex min-h-0 flex-1 flex-col" onKeyDown={moveRowFocus}>
      <Collapsible className="shrink-0 border-b" open={filtering} onOpenChange={toggleFilter}>
        <div className={cn(PANTHER_PAGE_CONTENT, "flex flex-col")}>
          <div className="flex min-h-12 items-center gap-1">
            <HomeNavigation view={view} />
            <SharedTooltipTrigger
              label={filtering ? "Close filter" : "Filter this view"}
              side="bottom"
              render={
                <CollapsibleTrigger
                  ref={filterButton}
                  aria-label={filtering ? "Close filter" : `Filter ${label}`}
                  render={<Button size="icon" variant={filtering ? "secondary" : "ghost-muted"} />}
                >
                  <ListFilterIcon aria-hidden />
                </CollapsibleTrigger>
              }
            />
            <PageRefreshButton onClick={reloadHome} />
          </div>
          <CollapsiblePanel>
            <div className="pb-3">
              <SearchField
                autoFocus
                label="Filter this page"
                placeholder="Filter this page"
                clearLabel="Clear filter"
                maxLength={200}
                value={query}
                onValueChange={(value) => setFilter({ route, value })}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                  event.stopPropagation();
                  if (query) return;
                  event.preventDefault();
                  toggleFilter(false);
                  filterButton.current?.focus();
                }}
              />
            </div>
          </CollapsiblePanel>
        </div>
      </Collapsible>
      <div
        key={route}
        className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both @max-4xl/home:has-data-imminent:scroll-pb-28"
      >
        <div className={cn(PANTHER_PAGE_CONTENT, "flex flex-col gap-5 pt-3 pb-12 @2xl/home:pt-5")}>
          <h2 className="sr-only">{label}</h2>
          {view === "needs" ? (
            <HomeNeeds now={now} query={query} />
          ) : view === "waiting" ? (
            <HomeWaiting now={now} query={query} />
          ) : view === "running" || view === "automations" ? (
            <HomeAutomations running={view === "running"} now={now} query={query} />
          ) : view === "activity" ? (
            <HomeActivity now={now} query={query} />
          ) : view === "today" ? (
            <HomeToday now={now} query={query} />
          ) : (
            <HomeTasks view={view} now={now} query={query} />
          )}
        </div>
      </div>
    </div>
  );
}

function HomeNavigation({ view }: { readonly view: HomeView }) {
  const active = view === "decision" || view === "replies" ? "needs" : view;
  const link = (id: keyof typeof HOME_VIEWS) => (
    <PantherLink to="/home" search={{ view: id === "needs" ? undefined : id }} />
  );
  const item = (id: keyof typeof HOME_VIEWS) => (
    <ToolbarLink
      key={id}
      render={link(id)}
      aria-current={id === active ? "page" : undefined}
      className={cn(
        "flex h-12 items-center gap-1.5 border-b-2 border-transparent px-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground outline-ring hover:text-foreground focus-visible:-outline-offset-2 focus-visible:outline-2 aria-[current=page]:border-primary aria-[current=page]:text-info-foreground",
        id === "today" && "ms-auto",
      )}
    >
      {id === "today" ? <CalendarIcon aria-hidden className="size-4" /> : null}
      {HOME_VIEWS[id]}
    </ToolbarLink>
  );

  const dropdown = (ids: typeof VIEWS) => (
    <Menu>
      <MenuTrigger
        render={
          <ToolbarButton
            render={
              <Button size="sm-touch" variant={ids.includes(active) ? "ghost" : "ghost-muted"} />
            }
          />
        }
      >
        {ids.includes(active) ? HOME_VIEWS[active] : "More"}
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="start">
        {ids.map((id) => (
          <MenuItem key={id} render={link(id)}>
            {HOME_VIEWS[id]}
            {active === id ? <CheckIcon /> : null}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );

  return (
    <nav aria-label="Home views" className="-ms-2 min-w-0 flex-1">
      <Toolbar aria-label="Home views" loop className="hidden items-center gap-0.5 @3xl/home:flex">
        {PRIMARY.map(item)}
        {MORE.map(item)}
        {item("today")}
      </Toolbar>
      <Toolbar
        aria-label="Home views"
        loop
        className="hidden items-center @xl/home:flex @3xl/home:hidden"
      >
        {PRIMARY.map(item)}
        {dropdown(MORE)}
        {item("today")}
      </Toolbar>
      <Toolbar
        aria-label="Home views"
        loop
        className="flex items-center justify-between @xl/home:hidden"
      >
        {dropdown(VIEWS)}
        {active === "today" ? null : (
          <SharedTooltipTrigger
            label="Today"
            side="bottom"
            render={
              <ToolbarLink
                aria-label="Today"
                render={<Button size="icon" variant="ghost-muted" render={link("today")} />}
              >
                <CalendarIcon aria-hidden />
              </ToolbarLink>
            }
          />
        )}
      </Toolbar>
    </nav>
  );
}

function moveRowFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (
    event.defaultPrevented ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    !(event.target instanceof HTMLElement)
  )
    return;
  const search = event.target.matches("input[type=search]");
  if (!event.target.hasAttribute("data-home-row") && !search) return;
  const next = event.key === "ArrowDown" || (!search && event.key === "j");
  const previous = event.key === "ArrowUp" || (!search && event.key === "k");
  if (!next && !previous) return;
  const targets = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>("[data-home-row]"),
  ).filter((element) => element.getClientRects().length > 0);
  const index = targets.indexOf(event.target);
  const target = search && previous ? undefined : targets[search ? 0 : index + (next ? 1 : -1)];
  if (target) {
    event.preventDefault();
    target.focus();
  }
}
