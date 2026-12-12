import { Building2Icon, MailIcon, NotebookTextIcon, PaperclipIcon } from "lucide-react";
import { useState } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { Button } from "../../components/ui/button";
import { ItemAsk } from "../ai/ItemAsk";
import { HomeSection } from "../home/HomeSection";
import { companyGroup, crmPersonRef, presentRefs } from "../links/itemRef";
import { MailAgentActions } from "../mail/MailAgentActions";
import { sharedThreadRef } from "../mail/sharedMail";
import { PantherLink, usePantherPathParam } from "../panel/pantherRouter";
import { RefreshButton, TitlecatQueryView } from "../PantherPage";
import { MessageRecordLinks } from "../records/MessageRecordLinks";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { ContactEmail } from "./ContactEmail";
import { getPerson, getProject, getThread, type CrmActivity } from "./crmApi";
import { loadCrmConversation } from "./crmConversation";
import { fetchLinkedCompanies } from "./crmData";
import { CrmIssueResults } from "./CrmIssueResults";
import { addressList, HistoryBrowser } from "./CrmHistory";
import { addressText, CLOSED_STATE_TYPES, type CrmCompanySearch } from "./crmModel";
import { crmPersonObject } from "./crmObject";
import { CRM_LINK_CLASS, CRM_REASON, CrmPage, CrmPagination, Fact, formatDay } from "./CrmParts";
import { RecordIssues } from "./CrmRecordTasks";
import { NewIssueButton } from "./NewIssueButton";

export { CrmCompanyPage } from "./CrmCompanyPage";

export function CrmPersonPage() {
  const personId = usePantherPathParam("/crm/people/");
  const detail = useTitlecatQuery(`crm-person:${personId}`, (signal) =>
    getPerson(personId, signal),
  );
  const person = detail.status === "ready" ? detail.data.person : null;
  const title = person?.name || person?.email || "Person";
  return (
    <CrmPage
      title={title}
      actions={
        <>
          {person ? (
            <NewIssueButton
              source={{
                personIds: [person.id],
                ...(detail.status === "ready" && detail.data.company
                  ? { companyId: detail.data.company.id }
                  : {}),
              }}
              linkedTo={title}
            />
          ) : null}
          <RefreshButton onClick={detail.reload} />
        </>
      }
    >
      <TitlecatQueryView state={detail} reason={CRM_REASON}>
        {(data) => <PersonView key={data.person.id} data={data} />}
      </TitlecatQueryView>
    </CrmPage>
  );
}

function PersonView({ data }: { readonly data: Awaited<ReturnType<typeof getPerson>> }) {
  const [search, setSearch] = useState<CrmCompanySearch>({});
  const { person, company, activities } = data;
  const emails = [
    ...new Set([person.email, ...(person.emails ?? [])].map((email) => email.trim())),
  ].filter(Boolean);
  return (
    <>
      <div className="flex flex-col gap-3">
        <dl className="grid gap-3 @md/crm:grid-cols-2 @2xl/crm:grid-cols-3">
          {person.title ? <Fact label="Title">{person.title}</Fact> : null}
          {company ? (
            <Fact label="Company">
              <PantherLink
                to="/crm/companies/$companyId"
                params={{ companyId: company.id }}
                className={CRM_LINK_CLASS}
              >
                {company.name}
              </PantherLink>
            </Fact>
          ) : null}
          {emails.length ? (
            <div className="flex min-w-0 flex-col gap-0.5">
              <dt className="text-muted-foreground text-xs">Email</dt>
              {emails.map((email) => (
                <dd key={email} className="text-sm">
                  <ContactEmail email={email} />
                </dd>
              ))}
            </div>
          ) : null}
        </dl>
        {person.summary ? (
          <p className="max-w-prose text-pretty wrap-anywhere text-sm leading-relaxed">
            {person.summary}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <ItemAsk
            noun="contact"
            links={presentRefs([
              crmPersonRef(person.id, person.name || person.email || "Unnamed contact", {
                group: companyGroup(company?.id),
                snippet: person.title,
              }),
            ])}
            loadObjects={() => Promise.resolve([crmPersonObject(person, company, activities)])}
          />
          {emails[0] ? (
            <>
              <Button
                size="sm"
                variant="ghost-muted"
                render={<PantherLink to="/mail" search={{ mailbox: "crm", q: emails[0] }} />}
              >
                <MailIcon />
                Search CRM mail
              </Button>
              <Button
                size="sm"
                variant="ghost-muted"
                render={<PantherLink to="/granola" search={{ participant: emails[0] }} />}
              >
                <NotebookTextIcon />
                Search my Granola notes
              </Button>
            </>
          ) : null}
        </div>
      </div>
      <RecordIssues target={{ person: person.id }} compact />
      <HomeSection title="History">
        <HistoryBrowser target={{ person }} initial={data} search={search} onChange={setSearch} />
      </HomeSection>
    </>
  );
}

export function CrmProjectPage() {
  const projectId = usePantherPathParam("/crm/projects/");
  const detail = useTitlecatQuery(`crm-project:${projectId}`, (signal) =>
    getProject(projectId, signal),
  );
  return (
    <CrmPage
      title={detail.status === "ready" ? detail.data.project.name : "Project"}
      actions={<RefreshButton onClick={detail.reload} />}
    >
      <TitlecatQueryView state={detail} reason={CRM_REASON}>
        {({ project }) => (
          <>
            <div className="flex flex-col gap-3">
              <dl className="grid grid-cols-2 gap-3 @2xl/crm:grid-cols-4">
                <Fact label="Status">{project.status?.name ?? "Not set"}</Fact>
                <Fact label="Lead">{project.lead?.name ?? "Not set"}</Fact>
                <Fact label="Target">{formatDay(project.targetDate) ?? "Not set"}</Fact>
                <Fact label="Progress">
                  {project.progress.completed} of {project.progress.total} done
                </Fact>
              </dl>
            </div>
            {project.description?.trim() ? (
              <ChatMarkdown text={project.description} cwd={undefined} parseRawHtml={false} />
            ) : null}
            <HomeSection title="Open issues">
              <CrmIssueResults
                key={projectId}
                filters={{
                  projectIds: [projectId],
                  excludeStateTypes: CLOSED_STATE_TYPES,
                  sort: "priority",
                }}
                empty="No open issues in this project."
              />
            </HomeSection>
          </>
        )}
      </TitlecatQueryView>
    </CrmPage>
  );
}

const messageTime = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function CrmThreadPage() {
  const threadId = usePantherPathParam("/crm/threads/");
  return <CrmThreadView key={threadId} threadId={threadId} />;
}

function CrmThreadView({ threadId }: { readonly threadId: string }) {
  const [page, setPage] = useState(1);
  const thread = useTitlecatQuery(`crm-thread:${threadId}:${page}`, async (signal) => {
    const result = await getThread(threadId, signal, page);
    return { ...result, companies: await fetchLinkedCompanies(result.companyIds, signal) };
  });
  const title = thread.status === "ready" ? thread.data.subject || "Email thread" : "Email thread";
  return (
    <CrmPage title={title} actions={<RefreshButton onClick={thread.reload} />}>
      <TitlecatQueryView state={thread} reason={CRM_REASON}>
        {(data) => {
          const staff = data.messages.filter((message) => message.visibility === "staff");
          const paged = data.pagination.hasMore || page > 1;
          const ref = sharedThreadRef(
            { support: false },
            threadId,
            `/crm/threads/${encodeURIComponent(threadId)}`,
          );
          const company = data.companyIds.length === 1 ? data.companyIds[0] : undefined;
          return (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {data.companies.map((record) => (
                  <PantherLink
                    key={record.id}
                    to="/crm/companies/$companyId"
                    params={{ companyId: record.id }}
                    className={CRM_LINK_CLASS}
                  >
                    <Building2Icon aria-hidden className="size-4 shrink-0" />
                    <span className="wrap-anywhere">{record.name}</span>
                  </PantherLink>
                ))}
                {staff.some((message) => message.source === "gmail") ? (
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <PantherLink to="/mail" search={{ mailbox: "crm", thread: threadId }} />
                    }
                  >
                    <MailIcon />
                    Open in CRM mail
                  </Button>
                ) : null}
                {data.messages.some((message) => message.visibility === "support") ? (
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <PantherLink to="/mail" search={{ mailbox: "support", thread: threadId }} />
                    }
                  >
                    <MailIcon />
                    Open in Support
                  </Button>
                ) : null}
                {staff.length ? (
                  <NewIssueButton
                    source={{ threadId, ...(company ? { companyId: company } : {}) }}
                    linkedTo="this email thread"
                  />
                ) : null}
                {staff.length || paged ? (
                  <MailAgentActions
                    staffOnly
                    links={[ref]}
                    load={(signal, progress) =>
                      loadCrmConversation(threadId, ref, data, signal, progress)
                    }
                  />
                ) : null}
              </div>
              {paged ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-muted-foreground text-xs">
                    {page > 1 ? "Earlier messages" : `Latest ${data.messages.length} messages`}
                  </span>
                  <CrmPagination
                    page={page}
                    hasMore={data.pagination.hasMore && page < 1000}
                    onPage={setPage}
                  />
                </div>
              ) : null}
              <ol className="divide-y divide-border/70 border-t border-border/70">
                {data.messages.toReversed().map((message) => (
                  <ThreadMessage key={message.id} message={message} />
                ))}
              </ol>
            </>
          );
        }}
      </TitlecatQueryView>
    </CrmPage>
  );
}

function ThreadMessage({ message }: { readonly message: CrmActivity }) {
  const to = addressList(message.data.to);
  const cc = addressList(message.data.cc);
  const attachments = message.data.attachments ?? [];
  return (
    <li className="flex min-w-0 flex-col gap-3 py-5">
      <div className="flex flex-wrap items-baseline gap-2">
        <div className="min-w-[min(100%,14rem)] flex-1">
          <p className="wrap-anywhere font-medium text-sm">
            {message.visibility === "metadata"
              ? "Shared metadata only"
              : (addressText(message.data.from) ?? "Unknown sender")}
            {message.visibility === "private" ? " · Private" : null}
            {message.visibility === "support" ? " · Support" : null}
          </p>
          {to || cc ? (
            <p className="wrap-anywhere text-muted-foreground text-xs">
              {to ? `To ${to}` : null}
              {cc ? `${to ? " · " : ""}Cc ${cc}` : null}
            </p>
          ) : null}
        </div>
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
          {messageTime.format(new Date(message.occurredAt))}
        </span>
      </div>
      {message.visibility === "metadata" ? (
        <p className="text-muted-foreground text-sm">
          Only the date and type of this message are shared.
        </p>
      ) : (
        <>
          <MessageRecordLinks source="email" text={message.data.text} />
          <p className="max-w-prose whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">
            {message.data.text || "This message has no text."}
          </p>
        </>
      )}
      {attachments.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {attachments.map((file) => (
            <li
              key={file.id}
              className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs"
            >
              <PaperclipIcon aria-hidden className="size-4 shrink-0" />
              <span className="wrap-anywhere">{file.name}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
