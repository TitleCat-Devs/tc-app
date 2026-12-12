import {
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ListChecksIcon,
  ListFilterIcon,
  XIcon,
} from "lucide-react";
import { useState, useSyncExternalStore, type KeyboardEvent } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { PantherLink, usePantherLocation, usePantherNavigate } from "../panel/pantherRouter";
import { searchText } from "../panel/searchText";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { PantherPage, RefreshButton } from "../PantherPage";
import { HomeAutomations } from "./HomeAutomations";
import { reloadHome } from "./homeData";
import { GROUP_TITLES, HOME_VIEWS, isHomeView, type HomeView } from "./homeLogic";
import { HomeActivity, HomeNeeds, HomeTasks, HomeWaiting } from "./HomeQueue";
import { HomeToday } from "./HomeToday";
import { reloadSharedTitlecatQueries } from "../useTitlecatQuery";
import { HANDOVERS_KEY, QUESTIONS_KEY, reloadWork } from "./workApi";

const VIEWS = Object.keys(HOME_VIEWS) as ReadonlyArray<keyof typeof HOME_VIEWS>;
const FIRST = ["needs", "running", "waiting"] as const;

export function HomePage() {
  const { searchParams } = usePantherLocation();
  const account = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  const raw = searchParams.get("view");
  const view = isHomeView(raw) ? raw : "needs";
  const initialQuery = searchText(searchParams.get("q"), 200) ?? "";
  return (
    <PantherPage title="Home">
      <HomeWorkspace
        key={`${account}:${view}:${initialQuery}`}
        view={view}
        initialQuery={initialQuery}
      />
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
  const now = new Date(`${useNowMinute()}Z`);
  const [query, setQuery] = useState(initialQuery);
  const [filtering, setFiltering] = useState(Boolean(initialQuery));
  const [revision, setRevision] = useState(0);
  const navigate = usePantherNavigate();
  const label = view === "decision" || view === "replies" ? GROUP_TITLES[view] : HOME_VIEWS[view];
  const clearFilter = () => {
    setFiltering(false);
    setQuery("");
    if (initialQuery) void navigate({ to: "/home", search: { view }, replace: true });
  };
  const refresh = () => {
    reloadHome();
    reloadWork();
    reloadSharedTitlecatQueries(HANDOVERS_KEY, QUESTIONS_KEY);
    setRevision((value) => value + 1);
  };

  return (
    <div className="@container/home flex min-h-0 flex-1 flex-col" onKeyDown={moveFocus}>
      <div className="shrink-0 border-b bg-background">
        <div className="mx-auto flex w-full max-w-5xl flex-col px-3 @md/home:px-5 @3xl/home:px-8">
          <div className="flex min-h-12 items-center gap-1">
            <HomeNavigation view={view} />
            <SharedTooltipTrigger
              label="Filter this view"
              side="bottom"
              render={
                <Button
                  size="icon-sm"
                  variant={filtering ? "secondary" : "ghost-muted"}
                  aria-label={`Filter ${label}`}
                  aria-expanded={filtering}
                  onClick={filtering ? clearFilter : () => setFiltering(true)}
                >
                  <ListFilterIcon />
                </Button>
              }
            />
            <RefreshButton onClick={refresh} />
          </div>
          {filtering ? (
            <div className="mb-3 flex items-center gap-1">
              <Input
                type="search"
                size="sm"
                nativeInput
                autoFocus
                aria-label="Filter this page"
                placeholder="Filter this page"
                maxLength={200}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    clearFilter();
                  }
                }}
              />
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label="Clear filter"
                onClick={clearFilter}
              >
                <XIcon />
              </Button>
            </div>
          ) : null}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div
          key={revision}
          className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-3 pt-4 pb-12 @md/home:px-5 @3xl/home:px-8"
        >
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
  const more = VIEWS.slice(FIRST.length);
  const item = (id: keyof typeof HOME_VIEWS) => (
    <PantherLink
      key={id}
      to="/home"
      search={{ view: id === "needs" ? undefined : id }}
      data-home-view=""
      aria-current={id === active ? "page" : undefined}
      className={cn(
        "flex h-12 items-center gap-1.5 border-b-2 text-sm whitespace-nowrap outline-ring focus-visible:-outline-offset-2 focus-visible:outline-2",
        id === active
          ? "border-primary font-semibold text-foreground"
          : "border-transparent font-medium text-muted-foreground hover:text-foreground",
      )}
    >
      {id === "tasks" ? <ListChecksIcon aria-hidden className="size-4" /> : null}
      {id === "today" ? <CalendarIcon aria-hidden className="size-4" /> : null}
      {HOME_VIEWS[id]}
    </PantherLink>
  );

  const dropdown = (ids: typeof VIEWS) => (
    <Menu>
      <MenuTrigger
        render={<Button size="sm" variant={ids.includes(active) ? "secondary" : "ghost-muted"} />}
      >
        {ids.includes(active) ? HOME_VIEWS[active] : "More"}
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="start">
        {ids.map((id) => (
          <MenuItem key={id} render={<PantherLink to="/home" search={{ view: id }} />}>
            {HOME_VIEWS[id]}
            {active === id ? <CheckIcon /> : null}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );

  return (
    <nav aria-label="Home views" className="me-auto min-w-0">
      <div className="hidden items-center gap-5 @3xl/home:flex">{VIEWS.map(item)}</div>
      <div className="hidden items-center gap-3 @lg/home:flex @3xl/home:hidden">
        {FIRST.map(item)}
        {dropdown(more)}
      </div>
      <div className="flex items-center gap-3 @lg/home:hidden">
        {dropdown(VIEWS)}
        {active !== "tasks" ? (
          <SharedTooltipTrigger
            label="Tasks"
            side="bottom"
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label="Tasks"
                render={<PantherLink to="/home" search={{ view: "tasks" }} />}
              >
                <ListChecksIcon />
              </Button>
            }
          />
        ) : null}
        {active !== "today" ? (
          <SharedTooltipTrigger
            label="Today"
            side="bottom"
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label="Today"
                render={<PantherLink to="/home" search={{ view: "today" }} />}
              >
                <CalendarIcon />
              </Button>
            }
          />
        ) : null}
      </div>
    </nav>
  );
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (
    event.defaultPrevented ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    !(event.target instanceof HTMLElement)
  )
    return;
  const nav = event.target.hasAttribute("data-home-view");
  const search = event.target.matches("input[type=search]");
  if (!nav && !event.target.hasAttribute("data-home-row") && !search) return;
  const next = nav
    ? event.key === "ArrowRight"
    : event.key === "ArrowDown" || (!search && event.key === "j");
  const previous = nav
    ? event.key === "ArrowLeft"
    : event.key === "ArrowUp" || (!search && event.key === "k");
  if (!next && !previous) return;
  const targets = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(nav ? "[data-home-view]" : "[data-home-row]"),
  ).filter((element) => element.getClientRects().length > 0);
  const index = targets.indexOf(event.target);
  const target = search && previous ? undefined : targets[search ? 0 : index + (next ? 1 : -1)];
  if (target) {
    event.preventDefault();
    target.focus();
  }
}
