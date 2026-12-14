import { minuteTick } from "@t3tools/client-runtime/clock";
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
import { PantherPage, RefreshButton } from "../PantherPage";
import { HomeAutomations } from "./HomeAutomations";
import { reloadHome } from "./homeData";
import { GROUP_TITLES, HOME_VIEWS, isHomeView, type HomeView } from "./homeLogic";
import { HomeActivity, HomeNeeds, HomeTasks, HomeWaiting } from "./HomeQueue";
import { HomeToday } from "./HomeToday";
import { reloadSharedTitlecatQueries } from "../useTitlecatQuery";
import { HANDOVERS_KEY, QUESTIONS_KEY, reloadWork } from "./workApi";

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
        <div className="mx-auto flex w-full max-w-[74rem] flex-col px-3 @sm/home:px-4 @2xl/home:px-6 @4xl/home:px-8">
          <div className="flex min-h-12 items-center gap-1.5">
            <HomeNavigation view={view} />
            <SharedTooltipTrigger
              label="Filter this view"
              side="bottom"
              render={
                <Button
                  size="icon"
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
                size="icon"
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
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both @max-4xl/home:has-data-imminent:scroll-pb-28">
        <div
          key={revision}
          className="mx-auto flex w-full max-w-[74rem] flex-col gap-5 px-2 pt-3 pb-12 @sm/home:px-2.5 @2xl/home:px-5 @2xl/home:pt-5 @4xl/home:px-8"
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
  const item = (id: keyof typeof HOME_VIEWS) => (
    <PantherLink
      key={id}
      to="/home"
      search={{ view: id === "needs" ? undefined : id }}
      data-home-view=""
      aria-current={id === active ? "page" : undefined}
      className={cn(
        "flex h-12 items-center gap-1.5 border-b-2 font-medium text-sm whitespace-nowrap outline-ring transition-colors focus-visible:-outline-offset-2 focus-visible:outline-2",
        id === "today" && "ms-auto",
        id === active
          ? "border-primary text-info-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {id === "today" ? <CalendarIcon aria-hidden className="size-4" /> : null}
      {HOME_VIEWS[id]}
    </PantherLink>
  );

  const dropdown = (ids: typeof VIEWS) => (
    <Menu>
      <MenuTrigger
        data-home-view=""
        render={<Button size="sm" variant={ids.includes(active) ? "ghost" : "ghost-muted"} />}
      >
        {ids.includes(active) ? HOME_VIEWS[active] : "More"}
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="start">
        {ids.map((id) => (
          <MenuItem
            key={id}
            render={<PantherLink to="/home" search={{ view: id === "needs" ? undefined : id }} />}
          >
            {HOME_VIEWS[id]}
            {active === id ? <CheckIcon /> : null}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );

  return (
    <nav aria-label="Home views" className="min-w-0 flex-1">
      <div className="hidden items-center gap-5 @xl/home:flex">
        {PRIMARY.map(item)}
        {dropdown(MORE)}
        {item("today")}
      </div>
      <div className="-ms-2 flex items-center gap-1.5 @xl/home:hidden">
        <div className="me-auto">{dropdown(VIEWS)}</div>
        {(["tasks", "today"] as const).map((id) =>
          active === id ? null : (
            <SharedTooltipTrigger
              key={id}
              label={HOME_VIEWS[id]}
              side="bottom"
              render={
                <Button
                  size="icon"
                  variant="ghost-muted"
                  aria-label={HOME_VIEWS[id]}
                  render={<PantherLink to="/home" data-home-view="" search={{ view: id }} />}
                >
                  {id === "tasks" ? <ListChecksIcon /> : <CalendarIcon />}
                </Button>
              }
            />
          ),
        )}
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
