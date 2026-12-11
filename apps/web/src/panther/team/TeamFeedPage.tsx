import { Link, useParams } from "@tanstack/react-router";
import {
  CalendarIcon,
  ChevronDownIcon,
  CircleDotIcon,
  type LucideIcon,
  MailIcon,
  NotebookPenIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { useNowMinute } from "../../hooks/useNowMinute";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "../../components/ui/menu";
import { Spinner } from "../../components/ui/spinner";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { formatDay, CRM_REASON, CrmEmpty, CrmList, CrmPageBody, StateDot } from "../crm/CrmParts";
import { ItemPresence } from "../links/ItemPresence";
import { PantherPage, RefreshButton, TitlecatQueryView } from "../PantherPage";
import { useSharedTitlecatQuery } from "../useTitlecatQuery";
import {
  ALL_TEAMS,
  feedKey,
  loadTeamFeed,
  requestOlder,
  setFeedFilters,
  type TeamFeed,
  useCrmTeams,
  useFeedFilters,
} from "./teamData";
import {
  applyFilters,
  DEFAULT_FEED_FILTERS,
  FEED_SOURCES,
  type FeedFilters,
  type FeedRow,
  type FeedSource,
  groupByDay,
  labelChoices,
} from "./teamFeed";

const SOURCE_ICONS: Record<FeedSource, LucideIcon> = {
  issue: CircleDotIcon,
  email: MailIcon,
  meeting: CalendarIcon,
  other: NotebookPenIcon,
};

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

/**
 * `/crm/teams/$companyId`, or `/crm/teams` for every team: each issue and activity as it happened,
 * newest first, grouped by day. Raw on purpose: nothing summarized or reordered.
 */
export function TeamFeedPage() {
  const team = useParams({ strict: false, select: (params) => params.companyId }) ?? ALL_TEAMS;
  const teams = useCrmTeams();
  const filters = useFeedFilters();
  const key = feedKey(team, filters);
  const feed = useSharedTitlecatQuery(key, (signal) => loadTeamFeed(team, filters, signal));
  const name =
    team === ALL_TEAMS
      ? "All teams"
      : teams.status === "ready"
        ? (teams.data.find((entry) => entry.companyId === team)?.name ?? "Team")
        : "Team";

  return (
    <PantherPage title={name} actions={<RefreshButton onClick={feed.reload} />}>
      <CrmPageBody>
        <TitlecatQueryView state={feed} reason={CRM_REASON}>
          {(data) => (
            <FeedView
              key={team}
              team={team}
              data={data}
              filters={filters}
              onOlder={() => {
                requestOlder(key, data.steps);
                feed.reload();
              }}
            />
          )}
        </TitlecatQueryView>
      </CrmPageBody>
    </PantherPage>
  );
}

function FeedView({
  team,
  data,
  filters,
  onOlder,
}: {
  readonly team: string;
  readonly data: TeamFeed;
  readonly filters: FeedFilters;
  readonly onOlder: () => void;
}) {
  const [pendingSteps, setPendingSteps] = useState<number | null>(null);
  const loadingOlder = pendingSteps !== null && data.steps < pendingSteps;
  const rows = applyFilters(data.rows, filters);
  const days = groupByDay(rows, useNowMinute());

  return (
    <>
      <FeedFilterBar rows={data.rows} filters={filters} />
      {days.length === 0 ? (
        <CrmEmpty>
          {data.rows.length === 0
            ? team === ALL_TEAMS
              ? "Nothing here yet."
              : "Nothing for this team yet."
            : "Nothing matches these filters."}
        </CrmEmpty>
      ) : (
        days.map((day) => (
          <section key={day.key} aria-label={day.label} className="flex flex-col gap-2">
            <h2 className="px-1 font-medium text-muted-foreground text-xs">{day.label}</h2>
            <CrmList>
              {day.rows.map((row) => (
                <FeedRowItem key={row.key} row={row} />
              ))}
            </CrmList>
          </section>
        ))
      )}
      {data.horizon === null ? null : (
        <div className="flex flex-col items-center gap-2">
          <p className="text-muted-foreground text-xs">
            Showing everything since {formatDay(data.horizon)}.
          </p>
          <Button
            size="xs"
            variant="outline"
            disabled={loadingOlder}
            onClick={() => {
              setPendingSteps(data.steps + 1);
              onOlder();
            }}
          >
            {loadingOlder ? <Spinner /> : null}
            Show older
          </Button>
        </div>
      )}
    </>
  );
}

function FeedFilterBar({
  rows,
  filters,
}: {
  readonly rows: ReadonlyArray<FeedRow>;
  readonly filters: FeedFilters;
}) {
  const shown = FEED_SOURCES.flatMap(({ value }) =>
    filters.hiddenSources.includes(value) ? [] : [value],
  );
  const labels = labelChoices(rows, filters);
  const hidden = new Set(filters.hiddenLabels.map((label) => label.toLowerCase()));
  const isDefault =
    filters.hiddenSources.length === 0 &&
    filters.hiddenLabels.length === DEFAULT_FEED_FILTERS.hiddenLabels.length &&
    DEFAULT_FEED_FILTERS.hiddenLabels.every((label) => hidden.has(label.toLowerCase()));

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup
        multiple
        aria-label="Sources"
        value={shown}
        onValueChange={(next) =>
          setFeedFilters({
            ...filters,
            hiddenSources: FEED_SOURCES.flatMap(({ value }) =>
              next.includes(value) ? [] : [value],
            ),
          })
        }
      >
        {FEED_SOURCES.map(({ value, label }) => {
          const Icon = SOURCE_ICONS[value];
          return (
            <Toggle key={value} value={value} aria-label={label}>
              <Icon className="size-3.5" />
              <span className="max-sm:sr-only">{label}</span>
            </Toggle>
          );
        })}
      </ToggleGroup>
      <Menu>
        <MenuTrigger render={<Button size="sm" variant="outline" />}>
          {filters.hiddenLabels.length === 0
            ? "All labels"
            : `${filters.hiddenLabels.length} label${filters.hiddenLabels.length === 1 ? "" : "s"} hidden`}
          <ChevronDownIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuGroup>
            <MenuGroupLabel>Show issues labeled</MenuGroupLabel>
            {labels.length === 0 ? <MenuItem disabled>No labels yet</MenuItem> : null}
            {labels.map((label) => (
              <MenuCheckboxItem
                key={label}
                checked={!hidden.has(label.toLowerCase())}
                closeOnClick={false}
                onCheckedChange={(checked) =>
                  setFeedFilters({
                    ...filters,
                    hiddenLabels: checked
                      ? filters.hiddenLabels.filter(
                          (entry) => entry.toLowerCase() !== label.toLowerCase(),
                        )
                      : [...filters.hiddenLabels, label],
                  })
                }
              >
                {label}
              </MenuCheckboxItem>
            ))}
          </MenuGroup>
        </MenuPopup>
      </Menu>
      {isDefault ? null : (
        <Button size="sm" variant="ghost" onClick={() => setFeedFilters(DEFAULT_FEED_FILTERS)}>
          Reset filters
        </Button>
      )}
    </div>
  );
}

function FeedRowItem({ row }: { readonly row: FeedRow }) {
  const Icon = SOURCE_ICONS[row.source];
  const body = (
    <>
      <span className="w-16 shrink-0 text-muted-foreground text-xs tabular-nums">
        {timeFormat.format(new Date(row.at))}
      </span>
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          {row.issue ? (
            <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
              {row.issue.identifier}
            </span>
          ) : null}
          <span className="truncate text-sm">{row.title}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
          <span className="shrink-0">{row.change}</span>
          {row.issue?.state.name ? (
            <>
              <span aria-hidden>·</span>
              <StateDot state={row.issue.state} />
              <span className="shrink-0">{row.issue.state.name}</span>
            </>
          ) : null}
          {row.labels.length > 0 ? (
            <>
              <span aria-hidden>·</span>
              <span className="truncate">{row.labels.join(", ")}</span>
            </>
          ) : null}
        </span>
      </span>
    </>
  );
  return (
    <li className="flex items-center hover:bg-accent/40">
      {row.target?.kind === "issue" ? (
        <Link
          to="/crm/issues/$issueId"
          params={{ issueId: row.target.id }}
          className="flex min-w-0 flex-1 items-center gap-3 py-2 ps-4 outline-ring focus-visible:-outline-offset-2 focus-visible:outline-2"
        >
          {body}
        </Link>
      ) : row.target?.kind === "thread" ? (
        <Link
          to="/crm/threads/$threadId"
          params={{ threadId: row.target.id }}
          className="flex min-w-0 flex-1 items-center gap-3 py-2 ps-4 outline-ring focus-visible:-outline-offset-2 focus-visible:outline-2"
        >
          {body}
        </Link>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-3 py-2 ps-4">{body}</div>
      )}
      <ItemPresence itemId={row.presenceId} compact className="shrink-0 ps-3" />
      <span className="hidden w-28 shrink-0 truncate px-4 text-end text-muted-foreground text-xs sm:block">
        {row.source === "issue" ? (row.assignee ?? "Unassigned") : null}
      </span>
    </li>
  );
}
