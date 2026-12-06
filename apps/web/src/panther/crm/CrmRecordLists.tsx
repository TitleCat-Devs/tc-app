import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { listCompanies, listPeople } from "./crmApi";
import { reloadCrmLists, useCrmProjects } from "./crmData";
import { CRM_REASON } from "./CrmIssuesPage";
import { CRM_ROW_CLASS, CrmEmpty, CrmList, CrmPageBody, formatDay, PersonRow } from "./CrmParts";

export function CrmProjectsPage() {
  const projects = useCrmProjects();
  return (
    <PantherPage
      title="Projects"
      actions={
        <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={reloadCrmLists}>
          <RefreshIcon size="md" />
        </Button>
      }
    >
      <CrmPageBody wide>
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
                      <Link
                        to="/crm/projects/$projectId"
                        params={{ projectId: project.id }}
                        className={CRM_ROW_CLASS}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm">{project.name}</span>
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
                      </Link>
                    </li>
                  );
                })}
              </CrmList>
            )
          }
        </TitlecatQueryView>
      </CrmPageBody>
    </PantherPage>
  );
}

/** Searches on submit, so typing doesn't send a request per keystroke. */
function SearchForm({
  initial,
  label,
  onSearch,
}: {
  readonly initial: string;
  readonly label: string;
  readonly onSearch: (query: string) => void;
}) {
  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(new FormData(event.currentTarget).get("q")?.toString().trim() ?? "");
      }}
    >
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          key={initial}
          name="q"
          type="search"
          defaultValue={initial}
          placeholder={label}
          aria-label={label}
        />
      </InputGroup>
    </form>
  );
}

export function CrmCompaniesPage() {
  const navigate = useNavigate();
  const q = useSearch({ from: "/_chat/crm/companies/", select: (search) => search.q }) ?? "";
  const companies = useTitlecatQuery(`crm-companies:${q}`, (signal) =>
    listCompanies(q, signal).then((response) => response.companies),
  );
  return (
    <PantherPage
      title="Companies"
      actions={
        <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={companies.reload}>
          <RefreshIcon size="md" />
        </Button>
      }
    >
      <CrmPageBody wide>
        <SearchForm
          initial={q}
          label="Search companies"
          onSearch={(next) =>
            void navigate({ to: "/crm/companies", search: next ? { q: next } : {} })
          }
        />
        <TitlecatQueryView state={companies} reason={CRM_REASON}>
          {(data) =>
            data.length === 0 ? (
              <CrmEmpty>{q ? `No companies match “${q}”.` : "No companies yet."}</CrmEmpty>
            ) : (
              <CrmList>
                {data.map((company) => (
                  <li key={company.id}>
                    <Link
                      to="/crm/companies/$companyId"
                      params={{ companyId: company.id }}
                      className={CRM_ROW_CLASS}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">{company.name}</span>
                        <span className="block truncate text-muted-foreground text-xs">
                          {[company.stage, company.domains?.[0]].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                        {formatDay(company.lastActivityAt)}
                      </span>
                    </Link>
                  </li>
                ))}
              </CrmList>
            )
          }
        </TitlecatQueryView>
      </CrmPageBody>
    </PantherPage>
  );
}

export function CrmPeoplePage() {
  const navigate = useNavigate();
  const q = useSearch({ from: "/_chat/crm/people/", select: (search) => search.q }) ?? "";
  const [page, setPage] = useState({ q, page: 1 });
  const current = page.q === q ? page.page : 1;
  const people = useTitlecatQuery(`crm-people:${q}:${current}`, (signal) =>
    listPeople(q, current, signal),
  );
  return (
    <PantherPage
      title="People"
      actions={
        <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={people.reload}>
          <RefreshIcon size="md" />
        </Button>
      }
    >
      <CrmPageBody wide>
        <SearchForm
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
              {current > 1 || data.peoplePagination.hasMore ? (
                <div className="flex items-center justify-center gap-2">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={current <= 1}
                    onClick={() => setPage({ q, page: current - 1 })}
                  >
                    Previous
                  </Button>
                  <span className="text-muted-foreground text-xs tabular-nums">Page {current}</span>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!data.peoplePagination.hasMore}
                    onClick={() => setPage({ q, page: current + 1 })}
                  >
                    Next
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </TitlecatQueryView>
      </CrmPageBody>
    </PantherPage>
  );
}
