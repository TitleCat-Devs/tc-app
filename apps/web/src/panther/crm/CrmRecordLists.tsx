import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
import { ArrowDownWideNarrowIcon, CircleUserIcon, LayersIcon } from "lucide-react";
import { useState } from "react";

import { PageControls } from "../ui/PageControls";
import { Button } from "../../components/ui/button";
import { PantherLink, usePantherLocation, usePantherNavigate } from "../panel/pantherRouter";
import { PageRefreshButton, TitlecatQueryView } from "../PantherPage";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { PropertyMenu } from "./CrmIssueFields";
import { crmDisplayName } from "./crmModel";
import { listCompanies, listPeople } from "./crmApi";
import { reloadCrmLists, useCrmProjects } from "./crmData";
import {
  CRM_ROW_CLASS,
  CrmEmpty,
  CrmList,
  CrmPage,
  CrmSearchForm,
  formatDay,
  PersonRow,
} from "./CrmParts";

function RecordLabel({ name, details }: { readonly name: string; readonly details: string }) {
  return (
    <span className="grid min-w-0 flex-1 items-center gap-y-0.5 @4xl/list:grid-cols-2 @4xl/list:gap-x-4">
      <span className="line-clamp-2 wrap-anywhere font-medium text-sm">{name}</span>
      <span className="truncate text-muted-foreground text-xs">{details}</span>
    </span>
  );
}

export function CrmProjectsPage() {
  const projects = useCrmProjects();
  return (
    <CrmPage title="Projects" actions={<PageRefreshButton onClick={reloadCrmLists} />}>
      <TitlecatQueryView state={projects}>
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
                      <RecordLabel
                        name={project.name}
                        details={[project.status?.name, project.lead?.name]
                          .filter(Boolean)
                          .join(" · ")}
                      />
                      <span className="flex shrink-0 flex-col items-end gap-0.5 text-end text-muted-foreground text-xs tabular-nums @lg/list:flex-row @lg/list:gap-4">
                        <span>
                          {project.progress.completed}/{project.progress.total}
                          <span className="sr-only"> issues complete</span>
                        </span>
                        <span className="@lg/list:w-24">
                          {target ? (
                            <>
                              <span className="sr-only">Target </span>
                              {target}
                            </>
                          ) : null}
                        </span>
                      </span>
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
    <CrmPage title="Companies" actions={<PageRefreshButton onClick={companies.reload} />}>
      <CrmSearchForm
        initial={q}
        label="Search companies"
        onSearch={(next) =>
          void navigate({ to: "/crm/companies", search: next ? { q: next } : {} })
        }
      />
      <TitlecatQueryView state={companies}>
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
  const stageLabels = new Map(stages.map(({ value, label }) => [value, label]));
  const stageLabel = stageLabels.get(stage) ?? crmDisplayName(stage);
  const sortLabel = COMPANY_SORTS.find((item) => item.value === sort)?.label;
  return (
    <>
      <Toolbar aria-label="Company filters" className="flex flex-wrap items-center gap-1">
        {stages.length > 1 ? (
          <PropertyMenu
            toolbar
            disabled={false}
            active={Boolean(stage)}
            label={`Stage · ${stageLabel}`}
            trigger={
              <>
                {stage ? <LayersIcon aria-hidden /> : null}
                <span className="max-w-40 truncate">{stage ? stageLabel : "Stage"}</span>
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
        {directory.viewerId ? (
          <ToolbarButton
            render={<Button size="sm" variant={mine ? "secondary" : "ghost-muted"} />}
            aria-label="My companies"
            aria-pressed={mine}
            onClick={() => {
              setMine(!mine);
              setLimit(COMPANY_PAGE_SIZE);
            }}
          >
            <CircleUserIcon aria-hidden className="hidden @sm/crm:block" />
            <span className="@sm/crm:hidden">Mine</span>
            <span className="hidden @sm/crm:inline">My companies</span>
          </ToolbarButton>
        ) : null}
        <PropertyMenu
          toolbar
          disabled={false}
          label={`Sort by · ${sortLabel}`}
          trigger={
            <>
              <ArrowDownWideNarrowIcon aria-hidden />
              <span className="@max-lg/crm:sr-only">{sortLabel}</span>
            </>
          }
          options={COMPANY_SORTS}
          value={sort}
          onSelect={setSort}
        />
        <span
          className="ms-auto pe-2 text-muted-foreground text-xs tabular-nums"
          aria-live="polite"
        >
          {matches.length.toLocaleString()} {matches.length === 1 ? "company" : "companies"}
        </span>
      </Toolbar>
      {sorted.length ? (
        <CrmList>
          {sorted.slice(0, limit).map((company) => (
            <li key={company.id}>
              <PantherLink
                to="/crm/companies/$companyId"
                params={{ companyId: company.id }}
                className={CRM_ROW_CLASS}
              >
                <RecordLabel
                  name={company.name}
                  details={[
                    company.stage &&
                      (stageLabels.get(company.stage) ?? crmDisplayName(company.stage)),
                    company.domains?.[0],
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                />
                <span className="hidden w-44 truncate text-muted-foreground text-xs @xl/list:block @4xl/list:w-1/4">
                  {company.ownerId ? (
                    <>
                      <span className="sr-only">Owner </span>
                      {company.ownerId}
                    </>
                  ) : null}
                </span>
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
    <CrmPage title="People" actions={<PageRefreshButton onClick={people.reload} />}>
      <CrmSearchForm
        initial={q}
        label="Search people"
        onSearch={(next) => void navigate({ to: "/crm/people", search: next ? { q: next } : {} })}
      />
      <TitlecatQueryView state={people}>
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
            <PageControls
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
