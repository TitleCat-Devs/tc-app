import { Toolbar, ToolbarLink } from "@ui-sdk/react/toolbar";
import { useState } from "react";
import {
  ActivityIcon,
  ArrowUpRightIcon,
  ChevronLeftIcon,
  MailIcon,
  MessagesSquareIcon,
  NotebookTextIcon,
} from "lucide-react";

import { PageControls } from "../ui/PageControls";
import { Button } from "../../components/ui/button";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { ItemAsk } from "../ai/ItemAsk";
import { reloadHomeProposals } from "../home/homeData";
import { HomeSection } from "../home/HomeSection";
import { SupportCaseRow } from "../home/HomeSupport";
import { fetchWork } from "../home/workApi";
import { LinkedSessionRows } from "../links/ItemPresence";
import { crmCompanyRef, presentRefs } from "../links/itemRef";
import type { ItemSession } from "../links/itemSessionsApi";
import { useItemSessions } from "../links/itemSessionsStore";
import { visibleItemSessions } from "../links/presenceDisplay";
import {
  PantherLink,
  usePantherLocation,
  usePantherNavigate,
  usePantherPanelHost,
  usePantherPathParam,
} from "../panel/pantherRouter";
import { PageRefreshButton, TitlecatQueryView } from "../PantherPage";
import { CompanyRecords, reloadCompanyFiles } from "../records/CompanyRecords";
import { useTitlecatQuery } from "../useTitlecatQuery";
import {
  getCompanyTimeline,
  isCompanyAccount,
  listKitProposals,
  type CrmCompany,
  type CrmPerson,
} from "./crmApi";
import { CompanyFeedback } from "./CompanyFeedback";
import { ActivityList, HistoryBrowser } from "./CrmHistory";
import {
  COMPANY_TABS,
  crmDisplayName,
  parseCrmCompanySearch,
  recentConversations,
  type CrmCompanySearch,
} from "./crmModel";
import { crmCompanyObject } from "./crmObject";
import {
  CRM_LINK_CLASS,
  CRM_ROW_CLASS,
  CrmEmpty,
  CrmList,
  CrmPage,
  CrmSearchForm,
  Fact,
  formatDay,
  PersonRow,
} from "./CrmParts";
import { RecordIssues } from "./CrmRecordTasks";
import { KitProposalList } from "./KitProposals";
import { NewIssueButton } from "./NewIssueButton";

type CompanyTab = keyof typeof COMPANY_TABS;
const sectionGroups = [
  ["overview", "history", "issues", "people"],
  ["files", "investigations", "work"],
] as const satisfies ReadonlyArray<ReadonlyArray<CompanyTab>>;
type CompanyDetail = Awaited<ReturnType<typeof getCompanyTimeline>>;

export function CrmCompanyPage() {
  const companyId = usePantherPathParam("/crm/companies/");
  const embedded = usePantherPanelHost() !== null;
  const { searchParams } = usePantherLocation();
  const search = parseCrmCompanySearch(Object.fromEntries(searchParams));
  const detail = useTitlecatQuery(`crm-company:${companyId}`, (signal) =>
    getCompanyTimeline(companyId, signal),
  );
  const company = detail.status === "ready" ? detail.data.company : null;

  return (
    <CrmPage
      title={
        embedded ? (
          (company?.name ?? "Company")
        ) : (
          <PantherLink
            to="/crm/companies"
            className="inline-flex items-center gap-1 rounded-sm outline-ring [-webkit-app-region:no-drag] hover:text-info-foreground focus-visible:outline-2"
          >
            <ChevronLeftIcon aria-hidden className="size-4" />
            Companies
          </PantherLink>
        )
      }
      actions={
        <>
          {company ? (
            <NewIssueButton source={{ companyId: company.id }} linkedTo={company.name} />
          ) : null}
          {company && search.tab === "files" ? null : (
            <PageRefreshButton
              onClick={() => {
                if (company && (!search.tab || search.tab === "overview"))
                  reloadCompanyFiles(company.id);
                detail.reload();
              }}
            />
          )}
        </>
      }
    >
      <TitlecatQueryView state={detail}>
        {(data) => (
          <CompanyView key={data.company.id} data={data} search={search} reload={detail.reload} />
        )}
      </TitlecatQueryView>
    </CrmPage>
  );
}

function CompanyView({
  data,
  search,
  reload,
}: {
  readonly data: CompanyDetail;
  readonly search: CrmCompanySearch;
  readonly reload: () => void;
}) {
  const navigate = usePantherNavigate();
  const embedded = usePantherPanelHost() !== null;
  const { company, people, activities } = data;
  const sessions = visibleItemSessions(useItemSessions(`crm-company:${company.id}`));
  const tab = search.tab ?? "overview";
  const params = { companyId: company.id };
  const go = (next: CrmCompanySearch) => {
    void navigate({ to: "/crm/companies/$companyId", params, search: { ...next, tab } });
  };
  const last = formatDay(company.lastActivityAt);
  return (
    <>
      <div className="flex min-w-0 flex-col gap-2 @xl/crm:gap-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex min-w-0 flex-col gap-1">
            {!embedded ? (
              <h2 className="wrap-anywhere text-xl font-semibold tracking-tight">{company.name}</h2>
            ) : null}
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 wrap-anywhere text-muted-foreground text-xs @lg/crm:text-sm">
              {company.stage ? (
                <span className="font-medium text-foreground first-letter:uppercase">
                  {crmDisplayName(company.stage)}
                </span>
              ) : null}
              {company.domains?.[0] ? <span>{company.domains[0]}</span> : null}
              {company.ownerId ? <span>Owner {company.ownerId}</span> : null}
              {last ? <span>Last activity {last}</span> : null}
            </div>
          </div>
          <ItemAsk
            noun="company"
            links={presentRefs([crmCompanyRef(company.id, company.name, company.summary)])}
            loadObjects={() => Promise.resolve([crmCompanyObject(company, { people, activities })])}
          />
        </div>
        <nav aria-label="Company sections">
          <Toolbar
            aria-label="Company sections"
            className="flex flex-wrap items-center gap-x-0.5 border-b pb-2 @2xl/crm:gap-x-5 @2xl/crm:pb-0"
          >
            {sectionGroups.map((group) => (
              <div
                key={group[0]}
                className="flex flex-wrap gap-x-0.5 @max-lg/crm:w-full @2xl/crm:contents"
              >
                {group.map((key) => (
                  <ToolbarLink
                    key={key}
                    render={
                      <PantherLink
                        to="/crm/companies/$companyId"
                        params={params}
                        search={key === "overview" ? {} : { tab: key }}
                      />
                    }
                    aria-current={tab === key ? "page" : undefined}
                    className={cn(
                      "flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 font-medium text-sm outline-ring hover:bg-accent/70 focus-visible:-outline-offset-2 focus-visible:outline-2 pointer-coarse:min-h-11 @2xl/crm:min-h-10 @2xl/crm:rounded-none @2xl/crm:border-b-2 @2xl/crm:px-0 @2xl/crm:hover:bg-transparent",
                      tab === key
                        ? "border-primary bg-accent text-info-foreground @2xl/crm:bg-transparent"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {COMPANY_TABS[key]}
                    {key === "investigations" && sessions.length ? (
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {sessions.length}
                      </span>
                    ) : null}
                    {key === "people" && people.length ? (
                      <span className="hidden text-muted-foreground text-xs tabular-nums @2xl/crm:inline">
                        {people.length}
                      </span>
                    ) : null}
                  </ToolbarLink>
                ))}
              </div>
            ))}
          </Toolbar>
        </nav>
      </div>
      {tab === "overview" ? <Overview data={data} sessions={sessions} reload={reload} /> : null}
      {tab === "history" ? (
        <>
          <HistoryBrowser target={{ company }} initial={data} search={search} onChange={go} />
          <InvestigationLinks company={company} reload={reload} />
        </>
      ) : null}
      {tab === "issues" ? <CompanyIssues companyId={company.id} /> : null}
      {tab === "investigations" ? (
        <LinkedInvestigations company={company} sessions={sessions} />
      ) : null}
      {tab === "files" ? <CompanyRecords companyId={company.id} /> : null}
      {tab === "people" ? (
        <Contacts people={people} query={search.q ?? ""} onSearch={(q) => go({ q })} />
      ) : null}
      {tab === "work" ? <SupportCases companyId={company.id} /> : null}
    </>
  );
}

function CompanyLink({
  id,
  tab,
  label,
}: {
  readonly id: string;
  readonly tab: CompanyTab;
  readonly label: string;
}) {
  return (
    <PantherLink
      to="/crm/companies/$companyId"
      params={{ companyId: id }}
      search={{ tab }}
      className={CRM_LINK_CLASS}
    >
      {label}
    </PantherLink>
  );
}

function Overview({
  data,
  sessions,
  reload,
}: {
  readonly data: CompanyDetail;
  readonly sessions: ReadonlyArray<ItemSession>;
  readonly reload: () => void;
}) {
  const { company, people, activities } = data;
  return (
    <div className="grid min-w-0 items-start gap-5 @3xl/crm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] @3xl/crm:grid-rows-[max-content_1fr_auto] @3xl/crm:gap-x-8 @5xl/crm:gap-x-10">
      <div className="flex min-w-0 flex-col gap-5">
        <CompanyIssues compact companyId={company.id} />
      </div>
      <div className="min-w-0 @3xl/crm:row-span-2">
        <HomeSection
          title="Recent conversations"
          action={<CompanyLink id={company.id} tab="history" label="Full history" />}
        >
          <ActivityList
            activities={recentConversations(activities, 5)}
            companyId={company.id}
            empty="No email, meetings or notes yet."
          />
        </HomeSection>
      </div>
      <div className="min-w-0 empty:hidden">
        <CustomerSummary company={company} />
      </div>
      <div className="flex min-w-0 flex-col gap-5 empty:hidden">
        {people.length ? (
          <HomeSection
            title="People"
            description={people.length}
            action={<CompanyLink id={company.id} tab="people" label="All people" />}
          >
            <CrmList>
              {people.slice(0, 4).map((person) => (
                <PersonRow key={person.id} person={person} />
              ))}
            </CrmList>
          </HomeSection>
        ) : null}
        <SupportCases companyId={company.id} compact />
      </div>
      <div className="flex min-w-0 flex-col gap-5">
        <LinkedInvestigations company={company} sessions={sessions} compact />
        <CompanyRecords companyId={company.id} compact />
        <InvestigationLinks company={company} reload={reload} />
      </div>
    </div>
  );
}

function CustomerSummary({ company }: { readonly company: CrmCompany }) {
  const [expanded, setExpanded] = useState(false);
  const account = isCompanyAccount(company.account) ? company.account : null;
  const summary = company.summary?.trim();
  const reviewed = formatDay(company.summaryReviewedAt);
  const status = account?.status ?? account?.databaseStatus;
  const since = formatDay(account?.since);
  const lastOrder = formatDay(account?.lastOrderAt);
  const facts = [
    company.status && company.status.toLowerCase() !== status?.toLowerCase()
      ? { label: "CRM status", value: crmDisplayName(company.status) }
      : null,
    status ? { label: "Account", value: crmDisplayName(status) } : null,
    since ? { label: "Customer since", value: since } : null,
    account?.orders30d != null
      ? { label: "Orders in 30 days", value: String(account.orders30d) }
      : null,
    lastOrder ? { label: "Last order", value: lastOrder } : null,
  ].filter((fact) => fact !== null);

  if (!summary && !facts.length) return null;
  return (
    <HomeSection
      title="Account details"
      action={
        reviewed && summary ? (
          <span className="text-muted-foreground text-xs">Reviewed {reviewed}</span>
        ) : null
      }
    >
      {summary ? (
        <div className="min-w-0">
          <p
            className={cn(
              "whitespace-pre-line wrap-anywhere text-pretty text-sm leading-relaxed",
              !expanded && summary.length > 360 && "line-clamp-4",
            )}
          >
            {summary}
          </p>
          {summary.length > 360 ? (
            <div className="mt-1">
              <Button
                size="sm"
                variant="ghost-muted"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? "Show less" : "Read full summary"}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {facts.length ? (
        <dl className="grid grid-cols-2 gap-x-5 gap-y-3 @md/crm:flex @md/crm:flex-wrap">
          {facts.map(({ label, value }) => (
            <Fact key={label} label={label}>
              {value}
            </Fact>
          ))}
        </dl>
      ) : null}
    </HomeSection>
  );
}

function Contacts({
  people,
  query,
  onSearch,
}: {
  readonly people: ReadonlyArray<CrmPerson>;
  readonly query: string;
  readonly onSearch: (q: string) => void;
}) {
  const q = query.toLowerCase();
  const matches = q
    ? people.filter((person) =>
        [person.name, person.title, person.email, ...(person.emails ?? [])].some((value) =>
          value?.toLowerCase().includes(q),
        ),
      )
    : people;
  return (
    <>
      <CrmSearchForm initial={query} label="Find a person, role or email" onSearch={onSearch} />
      {matches.length ? (
        <CrmList>
          {matches.map((person) => (
            <PersonRow key={person.id} person={person} />
          ))}
        </CrmList>
      ) : (
        <CrmEmpty>{query ? "No matching contacts." : "No people at this company yet."}</CrmEmpty>
      )}
    </>
  );
}

const INVESTIGATION_PREVIEW = 4;

function LinkedInvestigations({
  company,
  sessions,
  compact = false,
}: {
  readonly company: CrmCompany;
  readonly sessions: ReadonlyArray<ItemSession>;
  readonly compact?: boolean;
}) {
  if (compact && !sessions.length) return null;
  return (
    <HomeSection
      title="Linked investigations"
      action={
        compact && sessions.length > INVESTIGATION_PREVIEW ? (
          <CompanyLink id={company.id} tab="investigations" label="See all" />
        ) : null
      }
    >
      {sessions.length ? (
        <CrmList>
          <LinkedSessionRows
            sessions={compact ? sessions.slice(0, INVESTIGATION_PREVIEW) : sessions}
          />
        </CrmList>
      ) : (
        <CrmEmpty>No linked threads yet.</CrmEmpty>
      )}
      {!compact ? (
        <PantherLink
          to="/sessions"
          search={{ source: "panther", q: company.name }}
          className={cn(CRM_LINK_CLASS, "w-fit")}
        >
          <MessagesSquareIcon aria-hidden className="size-4 shrink-0" />
          <span className="wrap-anywhere">Search team sessions for {company.name}</span>
          <ArrowUpRightIcon aria-hidden className="size-4 shrink-0" />
        </PantherLink>
      ) : null}
    </HomeSection>
  );
}

function InvestigationLinks({
  company,
  reload,
}: {
  readonly company: CrmCompany;
  readonly reload: () => void;
}) {
  const domain = company.domains?.find((value) => /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value));
  const links = [
    {
      icon: MailIcon,
      label: "Search CRM mail",
      to: "/mail",
      search: { mailbox: "crm", q: domain ?? company.name },
    },
    {
      icon: NotebookTextIcon,
      label: "Search my Granola notes",
      to: "/granola",
      search: domain ? { participant: domain } : { q: company.name },
    },
    {
      icon: MessagesSquareIcon,
      label: "Search team sessions",
      to: "/sessions",
      search: { source: "panther", q: company.name },
    },
    {
      icon: ActivityIcon,
      label: "See issues and activity",
      to: "/crm/teams/$companyId",
      params: { companyId: company.id },
    },
  ];
  return (
    <HomeSection
      title="Related work"
      action={<CompanyFeedback company={company} onPosted={reload} />}
    >
      <CrmList>
        {links.map(({ icon: Icon, label, to, search, params }) => (
          <li key={to}>
            <PantherLink
              to={to}
              {...(search ? { search } : {})}
              {...(params ? { params } : {})}
              className={CRM_ROW_CLASS}
            >
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
              <ArrowUpRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </PantherLink>
          </li>
        ))}
      </CrmList>
    </HomeSection>
  );
}

function CompanyIssues({
  companyId,
  compact = false,
}: {
  readonly companyId: string;
  readonly compact?: boolean;
}) {
  const [revision, setRevision] = useState(0);
  const suggestions = (
    <KitProposals
      companyId={companyId}
      onDecided={() => {
        reloadHomeProposals();
        setRevision((value) => value + 1);
      }}
    />
  );
  return (
    <>
      {!compact ? suggestions : null}
      <RecordIssues target={{ company: companyId }} compact={compact} revision={revision} />
      {compact ? suggestions : null}
    </>
  );
}

function KitProposals({
  companyId,
  onDecided,
}: {
  readonly companyId: string;
  readonly onDecided: () => void;
}) {
  const proposals = useTitlecatQuery(`crm-kit-proposals:${companyId}`, (signal) =>
    listKitProposals(companyId, signal).then((response) => response.proposals),
  );
  if (proposals.status === "error")
    return (
      <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-sm">
        Couldn’t check Kit suggestions.
        <Button size="xs" variant="outline" onClick={proposals.reload}>
          Retry
        </Button>
      </div>
    );
  if (proposals.status !== "ready") return null;
  return (
    <KitProposalList
      proposals={proposals.data}
      onDecided={() => {
        proposals.reload();
        onDecided();
      }}
    />
  );
}

function SupportCases({
  companyId,
  compact = false,
}: {
  readonly companyId: string;
  readonly compact?: boolean;
}) {
  const [page, setPage] = useState(1);
  const now = new Date(`${useNowMinute()}Z`);
  const result = useTitlecatQuery(`crm-support:${companyId}:${page}:${compact}`, (signal) =>
    fetchWork({ companyId, view: "activity", page, perPage: compact ? 3 : 20 }, signal),
  );

  if (
    compact &&
    (result.status !== "ready" || !result.data?.supportEnabled || !result.data.cases.length)
  ) {
    return null;
  }
  return (
    <HomeSection
      title="Support activity"
      action={compact ? <CompanyLink id={companyId} tab="work" label="All cases" /> : null}
    >
      <TitlecatQueryView state={result}>
        {(data) => {
          if (!data) return <CrmEmpty>Support activity is unavailable.</CrmEmpty>;
          if (!data.supportEnabled)
            return <CrmEmpty>Your account doesn’t have access to Support.</CrmEmpty>;
          return (
            <>
              {data.cases.length ? (
                <CrmList>
                  {data.cases.map((row) => (
                    <SupportCaseRow
                      key={row.id}
                      item={row}
                      onChanged={result.reload}
                      now={now}
                      showActivity
                    />
                  ))}
                </CrmList>
              ) : (
                <CrmEmpty>No support cases for this company.</CrmEmpty>
              )}
              {compact ? null : (
                <PageControls page={data.page} hasMore={data.hasMore} onPage={setPage} />
              )}
            </>
          );
        }}
      </TitlecatQueryView>
    </HomeSection>
  );
}
