import {
  ArrowDownWideNarrowIcon,
  Building2Icon,
  CircleUserIcon,
  FolderKanbanIcon,
  LayersIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { PantherLink, usePantherLocation, usePantherNavigate } from "../panel/pantherRouter";
import { RefreshButton, TitlecatQueryView } from "../PantherPage";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { PropertyMenu } from "./CrmIssueFields";
import { crmDisplayName } from "./crmModel";
import { listCompanies, listPeople } from "./crmApi";
import { reloadCrmLists, useCrmProjects } from "./crmData";
import {
  CRM_REASON,
  CRM_ROW_CLASS,
  CrmEmpty,
  CrmList,
  CrmPage,
  CrmSearchForm,
  CrmPagination,
  formatDay,
  PersonRow,
} from "./CrmParts";

export function CrmProjectsPage() {
  const projects = useCrmProjects();
  return (
    <CrmPage title="Projects" actions={<RefreshButton onClick={reloadCrmLists} />}>
      <TitlecatQueryView state={projects} reason={CRM_REASON}>
        {(data) =>
          data.length === 0 ? (
            <CrmEmpty>No projects yet.</CrmEmpty>
          ) : (
            <CrmList>
              {data.map((project) => {
                const target = formatDay(project.targetDate);
                return (
                  <li key={project.id}>
                    <PantherLink
                      to="/crm/projects/$projectId"
                      params={{ projectId: project.id }}
                      className={CRM_ROW_CLASS}
                    >
                      <FolderKanbanIcon
                        aria-hidden
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-sm">{project.name}</span>
                        <span className="block truncate text-muted-foreground text-xs">
                          {[project.status?.name, project.lead?.name].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                        {project.progress.completed}/{project.progress.total}
                      </span>
                      {target ? (
                        <span className="w-16 shrink-0 text-end text-muted-foreground text-xs tabular-nums">
                          {target}
                        </span>
                      ) : null}
                    </PantherLink>
                  </li>
                );
              })}
            </CrmList>
          )
        }
      </TitlecatQueryView>
    </CrmPage>
  );
}

export function CrmCompaniesPage() {
  const navigate = usePantherNavigate();
  const { searchParams } = usePantherLocation();
  const q = searchParams.get("q") ?? "";
  const companies = useTitlecatQuery(`crm-companies:${q}`, (signal) => listCompanies(q, signal));
  return (
    <CrmPage title="Companies" actions={<RefreshButton onClick={companies.reload} />}>
      <CrmSearchForm
        initial={q}
        label="Search companies"
        onSearch={(next) =>
          void navigate({ to: "/crm/companies", search: next ? { q: next } : {} })
        }
      />
      <TitlecatQueryView state={companies} reason={CRM_REASON}>
        {(data) => <CompanyResults directory={data} query={q} />}
      </TitlecatQueryView>
    </CrmPage>
  );
}

const COMPANY_PAGE_SIZE = 50;
const COMPANY_SORTS = [
  { value: "recent", label: "Last activity" },
  { value: "name", label: "Company name" },
];

function CompanyResults({
  directory,
  query,
}: {
  readonly directory: Awaited<ReturnType<typeof listCompanies>>;
  readonly query: string;
}) {
  const [sort, setSort] = useState("recent");
  const [stage, setStage] = useState("");
  const [mine, setMine] = useState(false);
  const [limit, setLimit] = useState(COMPANY_PAGE_SIZE);
  const stages = [
    { value: "", label: "All stages" },
    ...(directory.stages ?? []).map(({ key, label }) => ({ value: key, label })),
  ];
  const matches = directory.companies.filter(
    (company) =>
      (!stage || company.stage === stage) &&
      (!mine || company.ownerId?.toLowerCase() === directory.viewerId?.toLowerCase()),
  );
  const sorted =
    sort === "recent"
      ? matches.toSorted(
          (a, b) =>
            (b.lastActivityAt ? Date.parse(b.lastActivityAt) : 0) -
            (a.lastActivityAt ? Date.parse(a.lastActivityAt) : 0),
        )
      : matches;
  const stageLabel = stages.find((item) => item.value === stage)?.label;
  const sortLabel = COMPANY_SORTS.find((item) => item.value === sort)?.label;
  return (
    <>
      <div
        role="group"
        aria-label="Company filters"
        className="-mx-2 flex flex-wrap items-center gap-y-1 @lg/crm:gap-x-1"
      >
        {stages.length > 1 ? (
          <PropertyMenu
            disabled={false}
            active={Boolean(stage)}
            label={`Stage · ${stageLabel}`}
            trigger={
              <>
                <LayersIcon />
                <span className="max-w-40 truncate">{stageLabel}</span>
              </>
            }
            options={stages}
            value={stage}
            onSelect={(next) => {
              setStage(next);
              setLimit(COMPANY_PAGE_SIZE);
            }}
          />
        ) : null}
        <PropertyMenu
          disabled={false}
          label={`Sort by · ${sortLabel}`}
          trigger={
            <>
              <ArrowDownWideNarrowIcon />
              {sortLabel}
            </>
          }
          options={COMPANY_SORTS}
          value={sort}
          onSelect={setSort}
        />
        {directory.viewerId ? (
          <Button
            size="sm"
            variant={mine ? "secondary" : "ghost-muted"}
            aria-pressed={mine}
            onClick={() => {
              setMine(!mine);
              setLimit(COMPANY_PAGE_SIZE);
            }}
          >
            <CircleUserIcon /> My companies
          </Button>
        ) : null}
        <span
          className="ms-auto pe-2 text-muted-foreground text-xs tabular-nums"
          aria-live="polite"
        >
          {matches.length.toLocaleString()} {matches.length === 1 ? "company" : "companies"}
        </span>
      </div>
      {sorted.length ? (
        <CrmList>
          {sorted.slice(0, limit).map((company) => (
            <li key={company.id}>
              <PantherLink
                to="/crm/companies/$companyId"
                params={{ companyId: company.id }}
                className={CRM_ROW_CLASS}
              >
                <Building2Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 wrap-anywhere font-medium text-sm">
                    {company.name}
                  </span>
                  <span className="mt-0.5 block truncate text-muted-foreground text-xs">
                    {[company.stage && crmDisplayName(company.stage), company.domains?.[0]]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                {company.ownerId ? (
                  <span className="hidden w-44 truncate text-muted-foreground text-xs @xl/list:block">
                    {company.ownerId}
                  </span>
                ) : null}
                <span className="shrink-0 text-end text-muted-foreground text-xs tabular-nums @xl/list:w-24">
                  <span className="sr-only">Last activity </span>
                  {formatDay(company.lastActivityAt)}
                </span>
              </PantherLink>
            </li>
          ))}
        </CrmList>
      ) : (
        <CrmEmpty>
          {stage || mine
            ? "No companies match these filters."
            : query
              ? `No companies match “${query}”.`
              : "No companies yet."}
        </CrmEmpty>
      )}
      {limit < sorted.length ? (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" onClick={() => setLimit(limit + COMPANY_PAGE_SIZE)}>
            Show more companies
          </Button>
        </div>
      ) : null}
    </>
  );
}

export function CrmPeoplePage() {
  const navigate = usePantherNavigate();
  const { searchParams } = usePantherLocation();
  const q = searchParams.get("q") ?? "";
  const [page, setPage] = useState({ q, page: 1 });
  const current = page.q === q ? page.page : 1;
  const people = useTitlecatQuery(`crm-people:${q}:${current}`, (signal) =>
    listPeople(q, current, signal),
  );
  return (
    <CrmPage title="People" actions={<RefreshButton onClick={people.reload} />}>
      <CrmSearchForm
        initial={q}
        label="Search people"
        onSearch={(next) => void navigate({ to: "/crm/people", search: next ? { q: next } : {} })}
      />
      <TitlecatQueryView state={people} reason={CRM_REASON}>
        {(data) => (
          <>
            {data.people.length === 0 ? (
              <CrmEmpty>{q ? `No one matches “${q}”.` : "No people yet."}</CrmEmpty>
            ) : (
              <CrmList>
                {data.people.map((person) => (
                  <PersonRow key={person.id} person={person} />
                ))}
              </CrmList>
            )}
            <CrmPagination
              page={current}
              hasMore={data.peoplePagination.hasMore}
              onPage={(next) => setPage({ q, page: next })}
            />
          </>
        )}
      </TitlecatQueryView>
    </CrmPage>
  );
}
