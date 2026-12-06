import { Link, useParams } from "@tanstack/react-router";
import { Building2Icon, PaperclipIcon } from "lucide-react";
import { useState } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { toastManager } from "../../components/ui/toast";
import { HomeSection } from "../home/HomeSection";
import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { useTitlecatQuery } from "../useTitlecatQuery";
import {
  decideKitProposal,
  getCompany,
  getCompanyTimeline,
  getPerson,
  getProject,
  getThread,
  listIssues,
  listKitProposals,
  listTasks,
  type CrmActivity,
  type CrmAddress,
} from "./crmApi";
import { CRM_REASON } from "./CrmIssuesPage";
import {
  ActivityList,
  addressText,
  AssistantSlot,
  CrmEmpty,
  CrmList,
  CrmPageBody,
  Fact,
  formatDay,
  IssueList,
  PersonRow,
} from "./CrmParts";

function RefreshButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={onClick}>
      <RefreshIcon size="md" />
    </Button>
  );
}

/** One row per email thread, newest first; other activity stays separate. */
function splitActivity(activities: ReadonlyArray<CrmActivity>) {
  const threads = new Map<string, CrmActivity>();
  const notes: CrmActivity[] = [];
  const other: CrmActivity[] = [];
  for (const activity of activities) {
    if (activity.kind === "email" && activity.threadId) {
      if (!threads.has(activity.threadId)) threads.set(activity.threadId, activity);
    } else if (activity.kind === "note") {
      notes.push(activity);
    } else {
      other.push(activity);
    }
  }
  return { threads: [...threads.values()], notes, other };
}

function OpenIssues({ filter }: { readonly filter: { company: string } | { person: string } }) {
  const issues = useTitlecatQuery(`crm-open-issues:${JSON.stringify(filter)}`, (signal) =>
    listTasks({ ...filter, owner: "all" }, signal),
  );
  return (
    <HomeSection title="Open issues">
      <TitlecatQueryView state={issues} reason={CRM_REASON}>
        {(data) => <IssueList issues={data.items} empty="No open issues." />}
      </TitlecatQueryView>
    </HomeSection>
  );
}

export function CrmCompanyPage() {
  const companyId = useParams({
    from: "/_chat/crm/companies/$companyId",
    select: (params) => params.companyId,
  });
  const detail = useTitlecatQuery(`crm-company:${companyId}`, (signal) =>
    getCompanyTimeline(companyId, signal),
  );
  return (
    <PantherPage
      title={detail.status === "ready" ? detail.data.company.name : "Company"}
      actions={<RefreshButton onClick={detail.reload} />}
    >
      <CrmPageBody>
        <TitlecatQueryView state={detail} reason={CRM_REASON}>
          {({ company, people, activities }) => {
            const { threads, notes, other } = splitActivity(activities);
            return (
              <>
                <div className="flex flex-col gap-3">
                  <h2 className="font-semibold text-xl tracking-tight">{company.name}</h2>
                  <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <Fact label="Stage">{company.stage || "Not set"}</Fact>
                    <Fact label="Status">{company.status || "Not set"}</Fact>
                    <Fact label="Owner">{company.ownerId || "Not set"}</Fact>
                    <Fact label="Website">{company.domains?.[0] || "Not set"}</Fact>
                  </dl>
                  {company.summary ? (
                    <p className="text-pretty text-sm">{company.summary}</p>
                  ) : null}
                </div>
                <AssistantSlot
                  kind="company"
                  id={company.id}
                  item={{
                    id: `crm-company:${company.id}`,
                    kind: "company",
                    title: company.name,
                    context: [
                      `Company: ${company.name}`,
                      company.stage ? `Stage: ${company.stage}` : null,
                      company.status ? `Status: ${company.status}` : null,
                      company.summary ? `Summary: ${company.summary}` : null,
                      people.length > 0
                        ? `People: ${people
                            .map((person) =>
                              [person.name ?? person.email, person.title]
                                .filter(Boolean)
                                .join(", "),
                            )
                            .join("; ")}`
                        : null,
                      ...activities
                        .slice(0, 25)
                        .map(
                          (activity) =>
                            `${activity.occurredAt.slice(0, 10)} ${activity.kind}: ${activity.subject ?? ""} ${activity.data.summary ?? activity.data.text?.slice(0, 400) ?? ""}`,
                        ),
                    ]
                      .filter((line) => line !== null)
                      .join("\n"),
                  }}
                />
                <KitProposals companyId={company.id} />
                <OpenIssues filter={{ company: company.id }} />
                <HomeSection title="People">
                  {people.length === 0 ? (
                    <CrmEmpty>No people at this company yet.</CrmEmpty>
                  ) : (
                    <CrmList>
                      {people.map((person) => (
                        <PersonRow key={person.id} person={person} />
                      ))}
                    </CrmList>
                  )}
                </HomeSection>
                <HomeSection title="Email threads">
                  <ActivityList activities={threads} empty="No email with this company yet." />
                </HomeSection>
                <HomeSection title="Meetings and activity">
                  <ActivityList activities={other} empty="No recent activity." />
                </HomeSection>
                <HomeSection title="Notes">
                  <ActivityList activities={notes} empty="No notes yet." />
                </HomeSection>
              </>
            );
          }}
        </TitlecatQueryView>
      </CrmPageBody>
    </PantherPage>
  );
}

/** Work Kit proposed for this company, waiting for someone to accept or dismiss it. */
function KitProposals({ companyId }: { readonly companyId: string }) {
  const proposals = useTitlecatQuery(`crm-kit-proposals:${companyId}`, (signal) =>
    listKitProposals(companyId, signal).then((response) => response.proposals),
  );
  const [deciding, setDeciding] = useState<string | null>(null);
  if (proposals.status !== "ready" || proposals.data.length === 0) return null;

  const decide = async (proposalId: string, decision: "accepted" | "dismissed") => {
    setDeciding(proposalId);
    const error = await decideKitProposal(proposalId, decision).then(
      () => null,
      (failure: unknown) => failure,
    );
    setDeciding(null);
    if (error !== null) {
      toastManager.add({
        type: "error",
        title: "Couldn’t save your decision",
        description: error instanceof Error ? error.message : String(error),
      });
    }
    proposals.reload();
  };

  return (
    <HomeSection title="Kit suggests">
      <CrmList>
        {proposals.data.map((proposal) => (
          <li key={proposal.id} className="flex items-start gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-sm">
                <Badge variant={proposal.kind === "draft" ? "info" : "secondary"}>
                  {proposal.kind === "draft" ? "Email" : "Task"}
                </Badge>
                <span className="truncate font-medium">{proposal.title}</span>
              </p>
              <p className="mt-1 line-clamp-3 text-muted-foreground text-xs">{proposal.body}</p>
            </div>
            <div className="flex shrink-0 gap-1">
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={deciding !== null}
                onClick={() => void decide(proposal.id, "dismissed")}
              >
                Dismiss
              </Button>
              <Button
                size="xs"
                disabled={deciding !== null}
                onClick={() => void decide(proposal.id, "accepted")}
              >
                Accept
              </Button>
            </div>
          </li>
        ))}
      </CrmList>
    </HomeSection>
  );
}

export function CrmPersonPage() {
  const personId = useParams({
    from: "/_chat/crm/people/$personId",
    select: (params) => params.personId,
  });
  const detail = useTitlecatQuery(`crm-person:${personId}`, (signal) =>
    getPerson(personId, signal),
  );
  return (
    <PantherPage
      title={detail.status === "ready" ? detail.data.person.name || "Person" : "Person"}
      actions={<RefreshButton onClick={detail.reload} />}
    >
      <CrmPageBody>
        <TitlecatQueryView state={detail} reason={CRM_REASON}>
          {({ person, company, activities }) => {
            const { threads, notes, other } = splitActivity(activities);
            const emails = [...new Set([person.email, ...(person.emails ?? [])])].filter(Boolean);
            return (
              <>
                <div className="flex flex-col gap-3">
                  <h2 className="font-semibold text-xl tracking-tight">
                    {person.name || person.email}
                  </h2>
                  <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <Fact label="Title">{person.title || "Not set"}</Fact>
                    <Fact label="Company">
                      {company ? (
                        <Link
                          to="/crm/companies/$companyId"
                          params={{ companyId: company.id }}
                          className="underline-offset-2 hover:underline"
                        >
                          {company.name}
                        </Link>
                      ) : (
                        "Not set"
                      )}
                    </Fact>
                    <Fact label="Email">
                      {emails.length > 0
                        ? emails.map((email, index) => (
                            <span key={email}>
                              {index > 0 ? ", " : null}
                              <a
                                href={`mailto:${email}`}
                                className="underline-offset-2 hover:underline"
                              >
                                {email}
                              </a>
                            </span>
                          ))
                        : "Not set"}
                    </Fact>
                  </dl>
                  {person.summary ? <p className="text-pretty text-sm">{person.summary}</p> : null}
                </div>
                <AssistantSlot kind="person" id={person.id} />
                <OpenIssues filter={{ person: person.id }} />
                <HomeSection title="Email threads">
                  <ActivityList activities={threads} empty="No email with this person yet." />
                </HomeSection>
                <HomeSection title="Meetings and notes">
                  <ActivityList activities={[...other, ...notes]} empty="No recent activity." />
                </HomeSection>
              </>
            );
          }}
        </TitlecatQueryView>
      </CrmPageBody>
    </PantherPage>
  );
}

const CLOSED_STATE_TYPES = ["completed", "canceled", "duplicate"];

export function CrmProjectPage() {
  const projectId = useParams({
    from: "/_chat/crm/projects/$projectId",
    select: (params) => params.projectId,
  });
  const detail = useTitlecatQuery(`crm-project:${projectId}`, (signal) =>
    Promise.all([
      getProject(projectId, signal),
      listIssues(
        {
          projectIds: [projectId],
          excludeStateTypes: CLOSED_STATE_TYPES,
          sort: "priority",
          limit: 100,
        },
        signal,
      ),
    ]).then(([{ project }, issues]) => ({ project, issues: issues.nodes })),
  );
  return (
    <PantherPage
      title={detail.status === "ready" ? detail.data.project.name : "Project"}
      actions={<RefreshButton onClick={detail.reload} />}
    >
      <CrmPageBody>
        <TitlecatQueryView state={detail} reason={CRM_REASON}>
          {({ project, issues }) => (
            <>
              <div className="flex flex-col gap-3">
                <h2 className="font-semibold text-xl tracking-tight">{project.name}</h2>
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Fact label="Status">{project.status?.name ?? "Not set"}</Fact>
                  <Fact label="Lead">{project.lead?.name ?? "Not set"}</Fact>
                  <Fact label="Target">{formatDay(project.targetDate) ?? "Not set"}</Fact>
                  <Fact label="Progress">
                    {project.progress.completed} of {project.progress.total} done
                  </Fact>
                </dl>
              </div>
              <AssistantSlot kind="project" id={project.id} />
              {project.description && project.description.trim() ? (
                <ChatMarkdown text={project.description} cwd={undefined} parseRawHtml={false} />
              ) : null}
              <HomeSection title="Open issues">
                <IssueList issues={issues} empty="No open issues in this project." />
              </HomeSection>
            </>
          )}
        </TitlecatQueryView>
      </CrmPageBody>
    </PantherPage>
  );
}

const MAX_THREAD_COMPANIES = 3;

function addressList(value: ReadonlyArray<CrmAddress | string> | string | null | undefined) {
  if (!value) return null;
  if (typeof value === "string") return value;
  return value.map(addressText).filter(Boolean).join(", ") || null;
}

const messageTime = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function CrmThreadPage() {
  const threadId = useParams({
    from: "/_chat/crm/threads/$threadId",
    select: (params) => params.threadId,
  });
  const thread = useTitlecatQuery(`crm-thread:${threadId}`, async (signal) => {
    const result = await getThread(threadId, signal);
    const companies = await Promise.all(
      result.companyIds
        .slice(0, MAX_THREAD_COMPANIES)
        .map((companyId) => getCompany(companyId, signal).then((response) => response.company)),
    );
    return { ...result, companies };
  });
  return (
    <PantherPage
      title={thread.status === "ready" ? thread.data.subject || "Email thread" : "Email thread"}
      actions={<RefreshButton onClick={thread.reload} />}
    >
      <CrmPageBody>
        <TitlecatQueryView state={thread} reason={CRM_REASON}>
          {(data) => (
            <>
              <div className="flex flex-col gap-2">
                <h2 className="text-balance font-semibold text-xl tracking-tight">
                  {data.subject || "(no subject)"}
                </h2>
                {data.companies.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {data.companies.map((company) => (
                      <Badge
                        key={company.id}
                        variant="outline"
                        size="lg"
                        render={
                          <Link to="/crm/companies/$companyId" params={{ companyId: company.id }} />
                        }
                      >
                        <Building2Icon />
                        {company.name}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
              <AssistantSlot kind="thread" id={threadId} />
              <ol className="flex flex-col gap-3">
                {/* The CRM returns the newest message first; read top to bottom. */}
                {data.messages.toReversed().map((message) => (
                  <ThreadMessage key={message.id} message={message} />
                ))}
              </ol>
              {data.pagination.hasMore ? (
                <p className="text-center text-muted-foreground text-xs">
                  Showing the latest {data.messages.length} messages.
                </p>
              ) : null}
            </>
          )}
        </TitlecatQueryView>
      </CrmPageBody>
    </PantherPage>
  );
}

function ThreadMessage({ message }: { readonly message: CrmActivity }) {
  const to = addressList(message.data.to);
  const cc = addressList(message.data.cc);
  const attachments = message.data.attachments ?? [];
  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card px-4 py-3">
      <div className="flex items-baseline gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-sm">
            {addressText(message.data.from) ?? "Unknown sender"}
          </p>
          {to || cc ? (
            <p className="truncate text-muted-foreground text-xs">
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
        <p className="text-muted-foreground text-sm">Only this message’s details are shared.</p>
      ) : (
        <p className="whitespace-pre-wrap break-words text-sm">{message.data.text ?? ""}</p>
      )}
      {attachments.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {attachments.map((file) => (
            <li key={file.id}>
              <Badge variant="outline" size="lg">
                <PaperclipIcon />
                {file.name}
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
