import {
  Building2Icon,
  CheckIcon,
  HistoryIcon,
  CircleUserIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  FolderKanbanIcon,
  HourglassIcon,
  MailIcon,
  RotateCcwIcon,
  UserIcon,
} from "lucide-react";
import type { KeybindingCommand } from "@t3tools/contracts";
import { Fragment, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { Button } from "../../components/ui/button";
import { IconAction } from "../ui/IconAction";
import { Kbd } from "../../components/ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { ItemAsk } from "../ai/ItemAsk";
import { presentRefs } from "../links/itemRef";
import { HomeSection } from "../home/HomeSection";
import { registerPageCommands, usePageShortcutLabel } from "../pageShortcuts";
import { PantherLink, usePantherPathParam } from "../panel/pantherRouter";
import { PageRefreshButton, TitlecatQueryView } from "../PantherPage";
import { MessageRecordLinks } from "../records/MessageRecordLinks";
import { reloadHomeAttention } from "../home/homeData";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { useTitlecatQuery } from "../useTitlecatQuery";
import {
  checkpointTask,
  getIssueLinks,
  getTask,
  transitionIssue,
  updateIssue,
  type CrmCompany,
  type CrmIssue,
  type CrmIssueFields,
  type CrmPerson,
  type CrmTaskDraft,
} from "./crmApi";
import { fetchLinkedCompanies, loadTeamOptions, reloadCrmLists } from "./crmData";
import { ActivityDisclosure } from "./CrmHistory";
import { IssueActivity, IssueComments, useIssueComment } from "./CrmIssueDiscussion";
import { DueDateButton, PropertyMenu, WaitingButton } from "./CrmIssueFields";
import {
  doneState,
  isClosedState,
  patchIssue,
  PRIORITY_NAMES,
  PRIORITY_ORDER,
  reopenState,
  transitionOutcome,
} from "./crmModel";
import { crmIssueItemRef, loadCrmIssueObject } from "./crmObject";
import {
  CRM_LINK_CLASS,
  CRM_ROW_CLASS,
  CrmList,
  CrmPage,
  formatDay,
  PriorityIcon,
  StateDot,
} from "./CrmParts";
import { errorMessage } from "../errorMessage";

interface IssueBundle {
  readonly issue: CrmIssue;
  readonly people: ReadonlyArray<CrmPerson>;
  readonly drafts: ReadonlyArray<CrmTaskDraft>;
  readonly threadId: string | null;
  readonly sourceActivityId: string | null;
  readonly companies: ReadonlyArray<CrmCompany>;
}

async function fetchIssue(issueId: string, signal: AbortSignal): Promise<IssueBundle> {
  // The issue route accepts a human identifier, but the task endpoint requires its UUID.
  const linkRequest = getIssueLinks(issueId, signal);
  const [task, links] = await Promise.all([
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(issueId)
      ? getTask(issueId, signal)
      : linkRequest.then(({ issue }) => getTask(issue.id, signal)),
    linkRequest,
  ]);
  const companies = await fetchLinkedCompanies(links.companyIds, signal);
  return {
    issue: task.issue,
    people: task.people,
    drafts: task.drafts,
    companies,
    threadId: task.threadId ?? null,
    sourceActivityId: task.sourceActivityId ?? null,
  };
}

/** `/crm/issues/$issueId`. */
export function CrmIssuePage() {
  const issueId = usePantherPathParam("/crm/issues/");
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  return <IssuePage key={`${epoch}:${issueId}`} issueId={issueId} />;
}

function IssuePage({ issueId }: { readonly issueId: string }) {
  const editor = useIssueComment();
  const bundle = useTitlecatQuery(`crm-issue:${issueId}`, (signal) => fetchIssue(issueId, signal));
  const ready = bundle.status === "ready" ? bundle.data.issue : null;
  return (
    <CrmPage
      title={ready ? ready.identifier : "Issue"}
      actions={
        <>
          <PageRefreshButton onClick={bundle.reload} disabled={editor.saving} />
          {ready ? (
            <Menu>
              <MenuTrigger render={<IconAction label="More actions" />}>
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
      <TitlecatQueryView state={bundle}>
        {(data) => (
          <IssueDetail key={data.issue.id} data={data} reload={bundle.reload} editor={editor} />
        )}
      </TitlecatQueryView>
    </CrmPage>
  );
}

function issueDescription(issue: CrmIssue) {
  return issue.description?.trim() ? issue.description : null;
}

function IssueDetail({
  data,
  reload,
  editor,
}: {
  readonly editor: ReturnType<typeof useIssueComment>;
  readonly data: IssueBundle;
  readonly reload: () => void;
}) {
  const [edited, setEdited] = useState<CrmIssue | null>(null);
  const { saving, setSaving } = editor;
  const [showHistory, setShowHistory] = useState(false);
  // A save shows at once; a newer revision from a reload replaces it.
  const issue = edited !== null && edited.version >= data.issue.version ? edited : data.issue;
  const options = useTitlecatQuery(`crm-team:${issue.teamId}`, () => loadTeamOptions(issue.teamId));
  const team = options.status === "ready" ? options.data : null;
  const closed = isClosedState(issue.state.type);
  const done = doneState(team);
  const reopen = reopenState(team);
  const markDoneShortcut = usePageShortcutLabel("crm", "panther.crm.markDone");

  /** Shows `optimistic` at once, then the CRM's copy; a 409 reloads the latest and says so. */
  const commit = async (
    optimistic: CrmIssue,
    request: () => Promise<{ readonly issue: CrmIssue }>,
  ): Promise<boolean> => {
    if (saving) return false;
    const epoch = titlecatSessionEpoch();
    setSaving(true);
    setEdited(optimistic);
    const result = await request().then(
      (response) => ({ ok: true as const, issue: response.issue }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    if (epoch !== titlecatSessionEpoch()) return false;
    setSaving(false);
    if (result.ok) {
      setEdited(result.issue);
      reloadCrmLists();
      reloadHomeAttention();
      return true;
    }
    setEdited(issue);
    if (titlecatErrorCode(result.error) === "conflict") {
      toastManager.add({
        type: "warning",
        title: "This issue changed",
        description: "Review the latest version and try your change again.",
      });
      reload();
      return false;
    }
    toastManager.add({
      type: "error",
      title: "Couldn’t save the issue",
      description: errorMessage(result.error),
    });
    return false;
  };

  const save = (fields: CrmIssueFields) => {
    const before = issue;
    const state = team?.states.find((option) => option.id === fields.stateId);
    const outcome = transitionOutcome(state?.type);
    return commit(patchIssue(before, fields, team), () =>
      outcome !== null && state !== undefined
        ? transitionIssue(before.id, before.version, { stateId: state.id, outcome })
        : updateIssue(before.id, before.version, fields),
    );
  };

  const markDone = () => {
    if (done !== null && !closed && !saving) void save({ stateId: done.id });
  };

  const setWaiting = (checkpointAt: string | null, waitingFor: string | null) => {
    const before = issue;
    return commit({ ...before, checkpointAt, waitingFor }, () =>
      checkpointTask(before.id, before.version, { checkpointAt, waitingFor }),
    );
  };

  const onCommand = useEffectEvent((command: KeybindingCommand) => {
    if (command !== "panther.crm.markDone") return false;
    markDone();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the page's "Mark done" shortcut with the shortcut dispatcher
  useEffect(() => registerPageCommands("crm", (command) => onCommand(command)), []);

  const assignee = issue.assignee?.name ?? issue.assignee?.email ?? null;
  const description = issueDescription(issue);
  const waitingUntil = closed ? null : formatDay(issue.checkpointAt);
  const hasLinks = Boolean(
    data.threadId || data.sourceActivityId || data.people.length || data.drafts.length,
  );
  return (
    <>
      <div className="flex flex-col gap-2 border-b border-border/70 pb-4">
        <IssueMeta issue={issue} companies={data.companies} />
        <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
          <h2 className="min-w-[min(100%,14rem)] flex-1 text-balance wrap-anywhere font-semibold text-xl tracking-tight">
            {issue.title}
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            {closed ? null : <WaitingButton issue={issue} disabled={saving} onSave={setWaiting} />}
            {closed ? (
              <Button
                size="sm"
                variant="outline"
                disabled={saving || reopen === null}
                onClick={() => {
                  if (reopen !== null) void save({ stateId: reopen.id });
                }}
              >
                <RotateCcwIcon />
                Reopen
              </Button>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button size="sm" disabled={saving || done === null} onClick={markDone} />
                  }
                >
                  <CheckIcon />
                  Mark done
                </TooltipTrigger>
                <TooltipPopup>
                  Mark done {markDoneShortcut ? <Kbd>{markDoneShortcut}</Kbd> : null}
                </TooltipPopup>
              </Tooltip>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <PropertyMenu
            label={`Status · ${issue.state.name ?? "No status"}`}
            value={issue.state.id ?? ""}
            disabled={saving || team === null}
            trigger={
              <>
                <StateDot state={issue.state} />
                <span className="max-w-40 truncate">{issue.state.name ?? "No status"}</span>
              </>
            }
            options={(team?.states ?? []).map((state) => ({ value: state.id, label: state.name }))}
            onSelect={(stateId) => void save({ stateId })}
          />
          <PropertyMenu
            label={`Priority · ${PRIORITY_NAMES[issue.priority] ?? PRIORITY_NAMES[0]}`}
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
            label={`Assignee · ${assignee ?? "Unassigned"}`}
            value={issue.assignee?.email ?? ""}
            disabled={saving || team === null}
            trigger={
              <>
                <CircleUserIcon aria-hidden className="@max-sm/crm:hidden" />
                <span className="max-w-40 truncate">{assignee ?? "Unassigned"}</span>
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
          <DueDateButton
            dueDate={issue.dueDate}
            closed={closed}
            disabled={saving}
            onChange={(dueOn) => void save({ dueOn })}
          />
          {options.status === "error" ? (
            <span className="flex items-center gap-1 text-destructive-foreground text-xs">
              Couldn’t load statuses and people.
              <Button size="xs" variant="ghost" onClick={options.reload}>
                Retry
              </Button>
            </span>
          ) : null}
          <div className="@3xl/crm:ms-auto">
            <ItemAsk
              noun="issue"
              links={presentRefs([crmIssueItemRef(issue, data.companies)])}
              loadObjects={async () => [await loadCrmIssueObject(issue, data.companies)]}
            />
          </div>
        </div>
        {waitingUntil ? (
          <p className="flex items-start gap-2 text-sm">
            <HourglassIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 wrap-anywhere">
              Waiting on {issue.waitingFor || "someone"} ·{" "}
              <span className="text-muted-foreground">Check back {waitingUntil}</span>
            </span>
          </p>
        ) : null}
      </div>

      <div
        className={
          hasLinks
            ? "grid min-w-0 items-start gap-5 @3xl/crm:grid-cols-[minmax(0,1fr)_minmax(16rem,35%)] @3xl/crm:grid-rows-[max-content_1fr] @3xl/crm:gap-x-8"
            : "flex min-w-0 flex-col gap-5"
        }
      >
        {description ? (
          <div className="flex min-w-0 flex-col gap-4">
            <MessageRecordLinks source="issue" text={description} />
            <ChatMarkdown text={description} cwd={undefined} parseRawHtml={false} />
          </div>
        ) : null}
        {hasLinks ? (
          <div className="min-w-0 @3xl/crm:col-start-2 @3xl/crm:row-span-2 @3xl/crm:row-start-1 @3xl/crm:border-s @3xl/crm:ps-6">
            <LinkedRecords data={data} />
          </div>
        ) : null}
        <div className="flex min-w-0 flex-col gap-4">
          <IssueComments
            issueId={issue.id}
            editor={editor}
            onPosted={(previousVersion, nextVersion) => {
              if (previousVersion === issue.version && nextVersion !== undefined) {
                setEdited({ ...issue, version: nextVersion, staffWide: false });
              } else if (nextVersion !== issue.version) {
                reload();
              }
            }}
          />
          <div>
            <Button
              size="sm"
              variant="ghost-muted"
              aria-expanded={showHistory}
              onClick={() => setShowHistory((shown) => !shown)}
            >
              <HistoryIcon />
              {showHistory ? "Hide change history" : "Show change history"}
            </Button>
          </div>
          {showHistory ? <IssueActivity key={issue.version} issueId={issue.id} /> : null}
        </div>
      </div>
    </>
  );
}

/** Linked companies as quiet links, then the project and labels. */
function IssueMeta({
  issue,
  companies,
}: {
  readonly issue: CrmIssue;
  readonly companies: ReadonlyArray<CrmCompany>;
}) {
  // Company labels repeat the linked companies shown just before them.
  const companyNames = new Set(companies.map((company) => company.name.toLowerCase()));
  const labels = issue.labels.nodes.filter(
    (label) => !companyNames.has((label.name ?? "").toLowerCase()),
  );
  if (companies.length === 0 && issue.project === null && labels.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-muted-foreground text-sm">
      {companies.length > 0 ? (
        <span className="flex min-w-0 items-center gap-1.5">
          <Building2Icon aria-hidden className="size-4 shrink-0 text-info-foreground" />
          <span className="min-w-0 wrap-anywhere">
            {companies.map((company, index) => (
              <Fragment key={company.id}>
                {index > 0 ? " · " : null}
                <PantherLink
                  to="/crm/companies/$companyId"
                  params={{ companyId: company.id }}
                  className={CRM_LINK_CLASS}
                >
                  {company.name}
                </PantherLink>
              </Fragment>
            ))}
          </span>
        </span>
      ) : null}
      {issue.project ? (
        <PantherLink
          to="/crm/projects/$projectId"
          params={{ projectId: issue.project.id }}
          className={CRM_LINK_CLASS}
        >
          <FolderKanbanIcon aria-hidden className="size-4 shrink-0" />
          <span className="wrap-anywhere">{issue.project.name ?? "Project"}</span>
        </PantherLink>
      ) : null}
      {labels.length ? (
        <span className="wrap-anywhere text-xs">
          {labels
            .map((label) => label.name)
            .filter(Boolean)
            .join(" · ")}
        </span>
      ) : null}
    </div>
  );
}

function LinkedRecords({ data }: { readonly data: IssueBundle }) {
  return (
    <HomeSection title="Linked records">
      <CrmList>
        {data.threadId ? (
          <li>
            <PantherLink
              to="/crm/threads/$threadId"
              params={{ threadId: data.threadId }}
              className={CRM_ROW_CLASS}
            >
              <MailIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="text-sm">Original conversation</span>
            </PantherLink>
          </li>
        ) : data.sourceActivityId ? (
          <li>
            <ActivityDisclosure activityId={data.sourceActivityId} allowIssue={false}>
              <span className="flex-1 text-sm">Original activity</span>
            </ActivityDisclosure>
          </li>
        ) : null}
        {data.people.map((person) => (
          <li key={person.id}>
            <PantherLink
              to="/crm/people/$personId"
              params={{ personId: person.id }}
              className={CRM_ROW_CLASS}
            >
              <UserIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-sm">{person.name || person.email}</span>
              {person.title ? (
                <span className="max-w-1/2 truncate text-muted-foreground text-xs">
                  {person.title}
                </span>
              ) : null}
            </PantherLink>
          </li>
        ))}
        {data.drafts.map((draft) => (
          <li key={draft.id}>
            <PantherLink
              to="/crm/drafts/$draftId"
              params={{ draftId: draft.id }}
              className={CRM_ROW_CLASS}
            >
              <MailIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 wrap-anywhere text-sm font-medium">
                  {draft.subject || "(no subject)"}
                </span>
                {draft.to ? (
                  <span className="block truncate text-muted-foreground text-xs">
                    To {draft.to}
                  </span>
                ) : null}
              </span>
              {draft.status && draft.status.toLowerCase() !== "draft" ? (
                <span className="text-muted-foreground text-xs">
                  {draft.status.slice(0, 1).toUpperCase() + draft.status.slice(1).toLowerCase()}
                </span>
              ) : draft.placeholderCount ? (
                <span className="font-medium text-warning-foreground text-xs">Needs input</span>
              ) : (
                <span className="font-medium text-info-foreground text-xs">Review draft</span>
              )}
            </PantherLink>
          </li>
        ))}
      </CrmList>
    </HomeSection>
  );
}
