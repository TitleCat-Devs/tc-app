import { Link, useParams } from "@tanstack/react-router";
import {
  Building2Icon,
  CircleUserIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  FolderKanbanIcon,
  MailIcon,
  UserIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../../components/ui/menu";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { randomUUID } from "../../lib/utils";
import { HomeSection } from "../home/HomeSection";
import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { useTitlecatQuery } from "../useTitlecatQuery";
import {
  addIssueComment,
  getCompany,
  getIssueDetail,
  getIssueLinks,
  getTask,
  listIssueComments,
  transitionIssue,
  updateIssue,
  type CrmCompany,
  type CrmIssue,
  type CrmIssueEvent,
  type CrmIssueFields,
  type CrmPerson,
  type CrmTaskDraft,
} from "./crmApi";
import { loadTeamOptions, reloadCrmLists } from "./crmData";
import { CRM_REASON } from "./CrmIssuesPage";
import { patchIssue, PRIORITY_NAMES, PRIORITY_ORDER, transitionOutcome } from "./crmModel";
import {
  AssistantSlot,
  CRM_ROW_CLASS,
  CrmEmpty,
  CrmList,
  CrmPageBody,
  formatDay,
  PriorityIcon,
  StateDot,
} from "./CrmParts";

interface IssueBundle {
  readonly issue: CrmIssue;
  readonly people: ReadonlyArray<CrmPerson>;
  readonly drafts: ReadonlyArray<CrmTaskDraft>;
  readonly companies: ReadonlyArray<CrmCompany>;
}

const MAX_LINKED_COMPANIES = 3;

async function fetchIssue(issueId: string, signal: AbortSignal): Promise<IssueBundle> {
  const [task, links] = await Promise.all([
    getTask(issueId, signal),
    getIssueLinks(issueId, signal),
  ]);
  const companies = await Promise.all(
    links.companyIds
      .slice(0, MAX_LINKED_COMPANIES)
      .map((companyId) => getCompany(companyId, signal).then((response) => response.company)),
  );
  return { issue: task.issue, people: task.people, drafts: task.drafts, companies };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** `/crm/issues/$issueId`. */
export function CrmIssuePage() {
  const issueId = useParams({ from: "/_chat/crm/issues/$issueId", select: (p) => p.issueId });
  const bundle = useTitlecatQuery(`crm-issue:${issueId}`, (signal) => fetchIssue(issueId, signal));
  const ready = bundle.status === "ready" ? bundle.data.issue : null;
  return (
    <PantherPage
      title={ready ? ready.identifier : "Issue"}
      actions={
        <>
          <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={bundle.reload}>
            <RefreshIcon size="md" />
          </Button>
          {ready ? (
            <Menu>
              <MenuTrigger
                render={<Button size="icon-sm" variant="ghost" aria-label="More actions" />}
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem render={<a href={ready.url} target="_blank" rel="noreferrer" />}>
                  <ExternalLinkIcon />
                  Open in TitleCat
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
        </>
      }
    >
      <CrmPageBody>
        <TitlecatQueryView state={bundle} reason={CRM_REASON}>
          {(data) => <IssueDetail key={data.issue.id} data={data} reload={bundle.reload} />}
        </TitlecatQueryView>
      </CrmPageBody>
    </PantherPage>
  );
}

function IssueDetail({
  data,
  reload,
}: {
  readonly data: IssueBundle;
  readonly reload: () => void;
}) {
  const [edited, setEdited] = useState<CrmIssue | null>(null);
  const [saving, setSaving] = useState(false);
  // A save shows at once; a newer revision from a reload replaces it.
  const issue = edited !== null && edited.version >= data.issue.version ? edited : data.issue;
  const options = useTitlecatQuery(`crm-team:${issue.teamId}`, () => loadTeamOptions(issue.teamId));
  const team = options.status === "ready" ? options.data : null;

  const save = async (fields: CrmIssueFields) => {
    const before = issue;
    setSaving(true);
    setEdited(patchIssue(before, fields, team));
    const state = team?.states.find((option) => option.id === fields.stateId);
    const outcome = transitionOutcome(state?.type);
    const request =
      outcome !== null && state !== undefined
        ? transitionIssue(before.id, before.version, { stateId: state.id, outcome })
        : updateIssue(before.id, before.version, fields);
    const result = await request.then(
      (response) => ({ ok: true as const, issue: response.issue }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    setSaving(false);
    if (result.ok) {
      setEdited(result.issue);
      reloadCrmLists();
      return;
    }
    setEdited(null);
    if (titlecatErrorStatus(result.error) === 409) {
      toastManager.add({
        type: "warning",
        title: "This issue changed",
        description: "Someone else edited it. Showing the latest version; try your change again.",
      });
      reload();
      return;
    }
    toastManager.add({
      type: "error",
      title: "Couldn’t save the issue",
      description: errorMessage(result.error),
    });
  };

  const assignee = issue.assignee?.name ?? issue.assignee?.email ?? null;
  const description = issue.description?.trim() ? issue.description : null;
  return (
    <>
      <div className="flex flex-col gap-3">
        <h2 className="text-balance font-semibold text-xl tracking-tight">{issue.title}</h2>
        <div className="flex flex-wrap items-center gap-1.5">
          <PropertyMenu
            label="Status"
            value={issue.state.id ?? ""}
            disabled={saving || team === null}
            trigger={
              <>
                <StateDot state={issue.state} />
                {issue.state.name ?? "No status"}
              </>
            }
            options={(team?.states ?? []).map((state) => ({ value: state.id, label: state.name }))}
            onSelect={(stateId) => void save({ stateId })}
          />
          <PropertyMenu
            label="Priority"
            value={String(issue.priority)}
            disabled={saving}
            trigger={
              <>
                <PriorityIcon priority={issue.priority} />
                {PRIORITY_NAMES[issue.priority] ?? PRIORITY_NAMES[0]}
              </>
            }
            options={PRIORITY_ORDER.map((priority) => ({
              value: String(priority),
              label: PRIORITY_NAMES[priority],
            }))}
            onSelect={(priority) => void save({ priority: Number(priority) })}
          />
          <PropertyMenu
            label="Assignee"
            value={issue.assignee?.email ?? ""}
            disabled={saving || team === null}
            trigger={
              <>
                <CircleUserIcon />
                {assignee ?? "Unassigned"}
              </>
            }
            options={[
              { value: "", label: "Unassigned" },
              ...(team?.assignees ?? []).map((person) => ({
                value: person.email,
                label: person.name,
              })),
            ]}
            onSelect={(email) => void save({ assigneeEmail: email || null })}
          />
          <div className="w-36">
            {/* Saves on blur, so typing a year digit by digit doesn't save each partial date. */}
            <Input
              key={issue.dueDate ?? ""}
              type="date"
              size="sm"
              aria-label="Due date"
              disabled={saving}
              defaultValue={issue.dueDate ?? ""}
              onBlur={(event) => {
                const value = event.target.value;
                if (value === (issue.dueDate ?? "")) return;
                if (value === "" || /^\d{4}-\d{2}-\d{2}$/.test(value)) {
                  void save({ dueOn: value || null });
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </div>
          {issue.project ? (
            <Badge variant="outline" size="lg">
              <FolderKanbanIcon />
              {issue.project.name ?? "Project"}
            </Badge>
          ) : null}
          {issue.labels.nodes.map((label) => (
            <Badge key={label.id} variant="secondary" size="lg">
              {label.name}
            </Badge>
          ))}
        </div>
      </div>

      <AssistantSlot
        kind="issue"
        id={issue.id}
        item={{
          id: `crm-issue:${issue.id}`,
          kind: "issue",
          title: `${issue.identifier} ${issue.title}`,
          context: [
            `Issue ${issue.identifier}: ${issue.title}`,
            `Status: ${issue.state.name ?? "none"}`,
            issue.dueDate ? `Due: ${issue.dueDate}` : null,
            issue.project?.name ? `Project: ${issue.project.name}` : null,
            issue.labels.nodes.length > 0
              ? `Labels: ${issue.labels.nodes.map((label) => label.name).join(", ")}`
              : null,
            description ? `Description:\n${description}` : null,
          ]
            .filter((line) => line !== null)
            .join("\n"),
        }}
      />

      {description ? (
        <ChatMarkdown text={description} cwd={undefined} parseRawHtml={false} />
      ) : (
        <p className="text-muted-foreground text-sm">No description.</p>
      )}

      <LinkedRecords data={data} />
      <IssueComments issueId={issue.id} />
      <IssueActivity issueId={issue.id} />
    </>
  );
}

function PropertyMenu({
  label,
  value,
  trigger,
  options,
  disabled,
  onSelect,
}: {
  readonly label: string;
  readonly value: string;
  readonly trigger: ReactNode;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly disabled: boolean;
  readonly onSelect: (value: string) => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        disabled={disabled}
        render={<Button size="xs" variant="outline" aria-label={label} />}
      >
        {trigger}
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuRadioGroup
          value={value}
          onValueChange={(next: string) => {
            if (next !== value) onSelect(next);
          }}
        >
          {options.map((option) => (
            <MenuRadioItem key={option.value || "none"} value={option.value} closeOnClick>
              {option.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function LinkedRecords({ data }: { readonly data: IssueBundle }) {
  if (data.companies.length === 0 && data.people.length === 0 && data.drafts.length === 0) {
    return null;
  }
  return (
    <HomeSection title="Linked">
      <CrmList>
        {data.companies.map((company) => (
          <li key={company.id}>
            <Link
              to="/crm/companies/$companyId"
              params={{ companyId: company.id }}
              className={CRM_ROW_CLASS}
            >
              <Building2Icon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-sm">{company.name}</span>
              {company.stage ? (
                <span className="shrink-0 text-muted-foreground text-xs">{company.stage}</span>
              ) : null}
            </Link>
          </li>
        ))}
        {data.people.map((person) => (
          <li key={person.id}>
            <Link
              to="/crm/people/$personId"
              params={{ personId: person.id }}
              className={CRM_ROW_CLASS}
            >
              <UserIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-sm">{person.name || person.email}</span>
              {person.title ? (
                <span className="shrink-0 text-muted-foreground text-xs">{person.title}</span>
              ) : null}
            </Link>
          </li>
        ))}
        {data.drafts.map((draft) => (
          <li key={draft.id}>
            <Link
              to="/crm/drafts/$draftId"
              params={{ draftId: draft.id }}
              className={CRM_ROW_CLASS}
            >
              <MailIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{draft.subject || "(no subject)"}</span>
                {draft.to ? (
                  <span className="block truncate text-muted-foreground text-xs">
                    To {draft.to}
                  </span>
                ) : null}
              </span>
              {draft.placeholderCount ? (
                <Badge variant="warning">Needs input</Badge>
              ) : (
                <Badge variant="info">Review draft</Badge>
              )}
            </Link>
          </li>
        ))}
      </CrmList>
    </HomeSection>
  );
}

const timeFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function formatTime(value: string | null) {
  return value ? timeFormat.format(new Date(value)) : null;
}

function IssueComments({ issueId }: { readonly issueId: string }) {
  const comments = useTitlecatQuery(`crm-issue-comments:${issueId}`, (signal) =>
    listIssueComments(issueId, signal),
  );
  return (
    <HomeSection title="Comments">
      <TitlecatQueryView state={comments} reason={CRM_REASON}>
        {(page) => (
          <div className="flex flex-col gap-3">
            {page.nodes.length === 0 ? (
              <p className="text-muted-foreground text-sm">No comments yet.</p>
            ) : (
              <ol className="flex flex-col gap-3">
                {/* The CRM lists a staff member's comments newest first. */}
                {page.nodes.toReversed().map((comment) => (
                  <li
                    key={comment.id}
                    className="flex flex-col gap-1 rounded-xl border bg-card px-4 py-3"
                  >
                    <p className="text-muted-foreground text-xs">
                      <span className="font-medium text-foreground">
                        {comment.user?.name ?? "Someone"}
                      </span>{" "}
                      {formatTime(comment.createdAt)}
                    </p>
                    <ChatMarkdown text={comment.body} cwd={undefined} parseRawHtml={false} />
                  </li>
                ))}
              </ol>
            )}
            {page.canComment === false ? null : (
              <CommentComposer issueId={issueId} onPosted={comments.reload} />
            )}
          </div>
        )}
      </TitlecatQueryView>
    </HomeSection>
  );
}

function CommentComposer({
  issueId,
  onPosted,
}: {
  readonly issueId: string;
  readonly onPosted: () => void;
}) {
  const [body, setBody] = useState("");
  // Kept across a failed post so retrying can't add the comment twice.
  const [commentId, setCommentId] = useState(() => randomUUID());
  const [posting, setPosting] = useState(false);

  const post = async () => {
    const text = body.trim();
    if (text.length === 0 || posting) return;
    setPosting(true);
    const error = await addIssueComment(issueId, commentId, text).then(
      () => null,
      (failure: unknown) => failure,
    );
    setPosting(false);
    if (error !== null) {
      toastManager.add({
        type: "error",
        title: "Couldn’t post the comment",
        description: errorMessage(error),
      });
      return;
    }
    setBody("");
    setCommentId(randomUUID());
    onPosted();
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void post();
      }}
    >
      <Textarea
        aria-label="Add a comment"
        placeholder="Add a comment…"
        value={body}
        disabled={posting}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void post();
          }
        }}
      />
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={posting || body.trim().length === 0}>
          Comment
        </Button>
      </div>
    </form>
  );
}

const RECENT_EVENTS = 10;

function eventText(event: CrmIssueEvent) {
  if (event.action === "created") return "created the issue";
  const changes = event.changes
    .map((change) =>
      change.to ? `set ${change.field} to ${change.to}` : `changed ${change.field}`,
    )
    .join(", ");
  return changes || "updated the issue";
}

function IssueActivity({ issueId }: { readonly issueId: string }) {
  const activity = useTitlecatQuery(`crm-issue-activity:${issueId}`, (signal) =>
    getIssueDetail(issueId, signal).then((response) => response.activity),
  );
  return (
    <HomeSection title="Activity">
      <TitlecatQueryView state={activity} reason={CRM_REASON}>
        {(events) =>
          events.length === 0 ? (
            <CrmEmpty>No activity yet.</CrmEmpty>
          ) : (
            <ol className="flex flex-col gap-1.5">
              {events.slice(-RECENT_EVENTS).map((event) => (
                <li key={event.id} className="flex items-baseline gap-2 text-sm">
                  <span className="min-w-0 flex-1 text-muted-foreground">
                    <span className="text-foreground">{event.actor.name ?? "TitleCat"}</span>{" "}
                    {eventText(event)}
                  </span>
                  <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                    {formatDay(event.occurredAt)}
                  </span>
                </li>
              ))}
            </ol>
          )
        }
      </TitlecatQueryView>
    </HomeSection>
  );
}
