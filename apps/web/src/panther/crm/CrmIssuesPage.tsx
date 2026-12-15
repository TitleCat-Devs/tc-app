import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
import {
  ArrowDownWideNarrowIcon,
  CalendarIcon,
  CircleDotIcon,
  CircleUserIcon,
  SignalHighIcon,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { useNowMinute } from "../../hooks/useNowMinute";
import { PantherLink, usePantherLocation, usePantherNavigate } from "../panel/pantherRouter";
import { PageRefreshButton, TitlecatQueryView } from "../PantherPage";
import type { CrmIssueView } from "./crmApi";
import { MY_ISSUES, reloadCrmLists, useCrmStaff, useCrmViews } from "./crmData";
import { PropertyMenu } from "./CrmIssueFields";
import { CrmIssueResults } from "./CrmIssueResults";
import {
  ISSUE_DATES,
  ISSUE_PRIORITIES,
  ISSUE_SORTS,
  ISSUE_STATES,
  issueViewSelections,
  issueViewState,
  parseCrmIssueSearch,
  viewFilters,
  type CrmIssueSearch,
} from "./crmModel";
import { CrmEmpty, CrmPage, CrmSearchForm } from "./CrmParts";
import { CrmViewActions } from "./CrmViewActions";
import { NewIssueButton } from "./NewIssueButton";

export function CrmIssuesPage() {
  const { searchParams } = usePantherLocation();
  const search = parseCrmIssueSearch(Object.fromEntries(searchParams));
  const viewId = search.view ?? MY_ISSUES;
  const builtin = viewId === MY_ISSUES || viewId === "all";
  const views = useCrmViews();
  const staff = useCrmStaff();
  const [revision, setRevision] = useState(0);
  const saved =
    views.status === "ready" ? views.data.find((item) => item.id === viewId) : undefined;
  const title =
    viewId === MY_ISSUES
      ? "My issues"
      : viewId === "all"
        ? "All issues"
        : (saved?.name ?? "Issues");
  return (
    <CrmPage
      title={title}
      actions={
        <>
          {staff.status === "ready" ? <NewIssueButton /> : null}
          <PageRefreshButton
            onClick={() => {
              reloadCrmLists();
              setRevision((value) => value + 1);
            }}
          />
        </>
      }
    >
      {!builtin && views.status !== "ready" ? (
        <TitlecatQueryView state={views}>{() => null}</TitlecatQueryView>
      ) : !builtin && !saved ? (
        <CrmEmpty>
          This view was removed or isn’t shared with you.{" "}
          <PantherLink to="/crm" className="underline">
            My issues
          </PantherLink>
        </CrmEmpty>
      ) : (
        <TitlecatQueryView state={staff}>
          {({ viewer, people }) => (
            <IssueBrowser
              key={viewId}
              viewer={viewer}
              people={people}
              saved={saved}
              search={search}
              revision={revision}
            />
          )}
        </TitlecatQueryView>
      )}
    </CrmPage>
  );
}

function IssueBrowser({
  viewer,
  people,
  saved,
  search,
  revision,
}: {
  readonly viewer: string;
  readonly people: ReadonlyArray<{ readonly email: string; readonly name: string | null }>;
  readonly saved: CrmIssueView | undefined;
  readonly search: CrmIssueSearch;
  readonly revision: number;
}) {
  const navigate = usePantherNavigate();
  const searchInput = useRef<HTMLInputElement>(null);
  const state = issueViewState(search, saved?.state, viewer);
  const selected = issueViewSelections(state, viewer);
  const filters = viewFilters(state, viewer, new Date(`${useNowMinute()}Z`));
  const scope = [
    filters.teamId && "team",
    (filters.labelIds || filters.excludeLabelIds) && "labels",
    (filters.projectIds || filters.excludeProjectIds) && "projects",
    (filters.stateIds || filters.excludeStateIds) && "workflow states",
    filters.topLevelOnly && "top-level issues",
    filters.includeArchived && "archived issues included",
    filters.createdAfter && `created since ${filters.createdAfter}`,
    filters.updatedSince && `updated since ${filters.updatedSince}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const dirty = Object.entries(search).some(
    ([key, value]) => key !== "view" && value !== undefined,
  );
  const owners = {
    any: "Anyone",
    me: "Assigned to me",
    none: "Unassigned",
    ...Object.fromEntries(
      people
        .filter((user) => user.email !== viewer)
        .map((person) => [person.email, person.name || person.email]),
    ),
  };
  const update = (patch: Record<string, unknown>) => {
    const next = parseCrmIssueSearch({ ...search, ...patch });
    void navigate({ to: "/crm", search: { ...next }, replace: true });
  };
  const baseline = saved?.state.search?.trim();
  const submitSearch = (q: string) => {
    update({ q: q || undefined, clear: !q && baseline ? 1 : undefined });
  };
  const empty =
    !dirty && !saved && search.view !== "all"
      ? "No open issues are assigned to you."
      : "No issues match this view.";

  return (
    <>
      <div className="flex min-w-0 flex-col gap-2">
        {saved && (saved.shared || scope) ? (
          <span className="wrap-anywhere text-muted-foreground text-xs">
            {[saved.shared && `Shared by ${saved.owner}`, scope && `Saved filters · ${scope}`]
              .filter(Boolean)
              .join(" · ")}
          </span>
        ) : null}
        <div className="flex items-center gap-1 @md/crm:gap-2">
          <CrmSearchForm
            ref={searchInput}
            initial={state.search ?? ""}
            label="Search issues"
            maxLength={240}
            onSearch={submitSearch}
          />
          <FilterMenu
            label="Sort by"
            compact
            icon={ArrowDownWideNarrowIcon}
            value={selected.sort}
            labels={ISSUE_SORTS}
            onChange={(value) => update({ issueSort: value })}
          />
          <CrmViewActions saved={saved} state={state} dirty={dirty} />
        </div>
        <Toolbar aria-label="Issue filters" className="flex flex-wrap items-center gap-1">
          <FilterMenu
            label="Status"
            active={selected.state !== "all"}
            icon={CircleDotIcon}
            value={selected.state}
            labels={ISSUE_STATES}
            onChange={(value) => update({ issueState: value })}
          />
          <FilterMenu
            label="Assignee"
            active={selected.owner !== "any"}
            icon={CircleUserIcon}
            value={selected.owner}
            labels={owners}
            onChange={(value) =>
              update({
                owner: value,
                ...(!saved && search.view !== "all" && value !== "me" ? { view: "all" } : {}),
              })
            }
          />
          <FilterMenu
            label="Priority"
            active={selected.priority !== "all"}
            icon={SignalHighIcon}
            value={selected.priority}
            labels={ISSUE_PRIORITIES}
            onChange={(value) => update({ priority: value })}
          />
          <FilterMenu
            label="Due date"
            active={selected.due !== "all"}
            icon={CalendarIcon}
            value={selected.due}
            labels={ISSUE_DATES}
            onChange={(value) => update({ due: value })}
          />
          {dirty ? (
            <ToolbarButton
              render={<Button size="sm" variant="ghost-muted" />}
              onClick={() => {
                searchInput.current?.focus();
                void navigate({
                  to: "/crm",
                  search: { view: search.view },
                  replace: true,
                });
              }}
            >
              Reset
            </ToolbarButton>
          ) : null}
        </Toolbar>
      </div>
      <CrmIssueResults
        key={`${revision}:${JSON.stringify(filters)}`}
        filters={filters}
        empty={empty}
      />
    </>
  );
}

function FilterMenu({
  label,
  active = false,
  compact = false,
  icon: Icon,
  value,
  labels,
  onChange,
}: {
  readonly label: string;
  readonly active?: boolean;
  readonly compact?: boolean;
  readonly icon: LucideIcon;
  readonly value: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly onChange: (value: string) => void;
}) {
  const selected = (Object.hasOwn(labels, value) && labels[value]) || "Custom";
  return (
    <PropertyMenu
      disabled={false}
      toolbar={!compact}
      active={active}
      label={`${label} · ${selected}`}
      value={value}
      trigger={
        <>
          {compact || active ? <Icon aria-hidden /> : null}
          <span className={compact ? "@max-md/crm:sr-only" : "max-w-40 truncate"}>
            {compact ? `${label} ${selected.toLowerCase()}` : active ? selected : label}
          </span>
        </>
      }
      options={Object.entries(labels).map(([id, name]) => ({ value: id, label: name }))}
      onSelect={onChange}
    />
  );
}
