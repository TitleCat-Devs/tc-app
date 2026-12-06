import { Link, useParams } from "@tanstack/react-router";
import {
  BotIcon,
  Building2Icon,
  CalendarIcon,
  CheckIcon,
  CircleUserIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  FolderKanbanIcon,
  HourglassIcon,
  MailIcon,
  RotateCcwIcon,
  UserIcon,
} from "lucide-react";
import { Fragment, useEffect, useEffectEvent, useState, type ReactNode } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Calendar } from "../../components/ui/calendar";
import { Input } from "../../components/ui/input";
import { Kbd } from "../../components/ui/kbd";
import { Label } from "../../components/ui/label";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../../components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { Spinner } from "../../components/ui/spinner";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useNowMinute } from "../../hooks/useNowMinute";
import { isMacPlatform, randomUUID } from "../../lib/utils";
import { weekStartsOn } from "../../timestampFormat";
import { useAskThread } from "../ai/askThread";
import { HomeSection } from "../home/HomeSection";
import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { useTitlecatQuery } from "../useTitlecatQuery";
import {
  addIssueComment,
  checkpointTask,
  getCompany,
  getIssueDetail,
  getIssueLinks,
  getTask,
  listIssueComments,
  transitionIssue,
  updateIssue,
  type CrmComment,
  type CrmCompany,
  type CrmIssue,
  type CrmIssueEvent,
  type CrmIssueFields,
  type CrmPerson,
  type CrmTaskDraft,
} from "./crmApi";
import { loadTeamOptions, reloadCrmLists } from "./crmData";
import { CRM_REASON } from "./CrmIssuesPage";
import {
  doneState,
  isClosedState,
  localDate,
  patchIssue,
  PRIORITY_NAMES,
  PRIORITY_ORDER,
  reopenState,
  transitionOutcome,
} from "./crmModel";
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

const SUBMIT_SHORTCUT =
  typeof navigator !== "undefined" && isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+↵";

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

function issueFacts(issue: CrmIssue) {
  return [
    `Issue ${issue.identifier}: ${issue.title}`,
    `Status: ${issue.state.name ?? "none"}`,
    issue.dueDate ? `Due: ${issue.dueDate}` : null,
    issue.project?.name ? `Project: ${issue.project.name}` : null,
    issue.labels.nodes.length > 0
      ? `Labels: ${issue.labels.nodes.map((label) => label.name).join(", ")}`
      : null,
  ];
}

function issueDescription(issue: CrmIssue) {
  return issue.description?.trim() ? issue.description : null;
}

function joinLines(lines: ReadonlyArray<string | null>) {
  return lines.filter((line) => line !== null).join("\n");
}

function handoffRules(identifier: string) {
  return [
    "Work this issue with the TitleCat tools: read_ticket and read_issue_comments for its latest state, company_info and ask_kit for company context.",
    `Post your progress and findings as a comment on ${identifier} with the TitleCat post_issue_comment tool, so the team can follow along in the CRM.`,
    "Never send email, and never change CRM records (status, assignee, due date, drafts) without asking me first.",
  ];
}

/** The issue as an agent needs it to work it: facts, companies, description and the discussion. */
function handoffContext(
  issue: CrmIssue,
  companies: ReadonlyArray<CrmCompany>,
  comments: ReadonlyArray<CrmComment> | null,
) {
  const description = issueDescription(issue);
  const discussion =
    comments === null
      ? "Comments: couldn’t be loaded; read them with read_issue_comments."
      : comments.length === 0
        ? "Comments: none yet."
        : [
            "Comments, oldest first:",
            // The CRM lists comments newest first.
            ...comments
              .toReversed()
              .map(
                (comment) =>
                  `- ${comment.user?.name ?? "Someone"}${comment.createdAt ? ` (${comment.createdAt})` : ""}: ${comment.body}`,
              ),
          ].join("\n");
  return joinLines([
    ...issueFacts(issue),
    `Issue id: ${issue.id}`,
    `Assignee: ${issue.assignee?.name ?? issue.assignee?.email ?? "unassigned"}`,
    companies.length > 0
      ? `Linked companies: ${companies.map((company) => `${company.name} (id ${company.id})`).join(", ")}`
      : null,
    description ? `Description:\n${description}` : null,
    discussion,
  ]);
}

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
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
  const closed = isClosedState(issue.state.type);
  const done = doneState(team);
  const reopen = reopenState(team);

  /** Shows `optimistic` at once, then the CRM's copy; a 409 reloads the latest and says so. */
  const commit = async (
    optimistic: CrmIssue,
    request: () => Promise<{ readonly issue: CrmIssue }>,
  ): Promise<boolean> => {
    setSaving(true);
    setEdited(optimistic);
    const result = await request().then(
      (response) => ({ ok: true as const, issue: response.issue }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    setSaving(false);
    if (result.ok) {
      setEdited(result.issue);
      reloadCrmLists();
      return true;
    }
    setEdited(null);
    if (titlecatErrorStatus(result.error) === 409) {
      toastManager.add({
        type: "warning",
        title: "This issue changed",
        description: "Someone else edited it. Showing the latest version; try your change again.",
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
    if (done === null || closed || saving) return;
    const before = issue;
    void commit(patchIssue(before, { stateId: done.id }, team), () =>
      transitionIssue(before.id, before.version, { stateId: done.id, outcome: "complete" }),
    );
  };

  const setWaiting = (checkpointAt: string | null, waitingFor: string | null) => {
    const before = issue;
    return commit({ ...before, checkpointAt, waitingFor }, () =>
      checkpointTask(before.id, before.version, { checkpointAt, waitingFor }),
    );
  };

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.key !== "Enter" || event.shiftKey || event.altKey) return;
    if (!(event.metaKey || event.ctrlKey) || isEditableTarget(event.target)) return;
    event.preventDefault();
    markDone();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the page's ⌘↵ "Mark done" shortcut
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const assignee = issue.assignee?.name ?? issue.assignee?.email ?? null;
  const description = issueDescription(issue);
  const waitingUntil = closed ? null : formatDay(issue.checkpointAt);
  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
          <h2 className="min-w-0 flex-1 text-balance font-semibold text-xl tracking-tight">
            {issue.title}
          </h2>
          <div className="flex shrink-0 items-center gap-1.5">
            <HandToAgentButton issue={issue} companies={data.companies} />
            <WaitingButton issue={issue} disabled={saving || closed} onSave={setWaiting} />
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
                  Mark done <Kbd>{SUBMIT_SHORTCUT}</Kbd>
                </TooltipPopup>
              </Tooltip>
            )}
          </div>
        </div>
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
        </div>
        <IssueMeta issue={issue} companies={data.companies} />
        {waitingUntil ? (
          <p className="flex items-center gap-1.5 text-muted-foreground text-sm">
            <HourglassIcon className="size-3.5 shrink-0" />
            <span className="min-w-0">
              Waiting on {issue.waitingFor || "someone"} · check back {waitingUntil}
            </span>
          </p>
        ) : null}
      </div>

      <AssistantSlot
        kind="issue"
        id={issue.id}
        item={{
          id: `crm-issue:${issue.id}`,
          kind: "issue",
          title: `${issue.identifier} ${issue.title}`,
          context: joinLines([
            ...issueFacts(issue),
            description ? `Description:\n${description}` : null,
          ]),
        }}
      />

      {description ? (
        <ChatMarkdown text={description} cwd={undefined} parseRawHtml={false} />
      ) : (
        <p className="text-muted-foreground text-sm">No description.</p>
      )}

      <LinkedRecords data={data} />
      <IssueActivity issueId={issue.id} />
      <IssueComments issueId={issue.id} />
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
          <Building2Icon className="size-3.5 shrink-0" />
          <span className="min-w-0">
            {companies.map((company, index) => (
              <Fragment key={company.id}>
                {index > 0 ? " · " : null}
                <Link
                  to="/crm/companies/$companyId"
                  params={{ companyId: company.id }}
                  className="rounded-sm outline-ring hover:text-foreground hover:underline focus-visible:outline-2"
                >
                  {company.name}
                </Link>
              </Fragment>
            ))}
          </span>
        </span>
      ) : null}
      {issue.project || labels.length > 0 ? (
        <span className="flex flex-wrap items-center gap-1">
          {issue.project ? (
            <Badge variant="outline">
              <FolderKanbanIcon />
              {issue.project.name ?? "Project"}
            </Badge>
          ) : null}
          {labels.map((label) => (
            <Badge key={label.id} variant="secondary">
              {label.name}
            </Badge>
          ))}
        </span>
      ) : null}
    </div>
  );
}

function parseDay(value: string) {
  return new Date(`${value}T00:00`);
}

function useToday() {
  const nowMinute = useNowMinute();
  return localDate(0, new Date(`${nowMinute}Z`));
}

/** "Set due date", or "Due Dec 12" in the warning tone once it has passed. */
function DueDateButton({
  dueDate,
  closed,
  disabled,
  onChange,
}: {
  readonly dueDate: string | null;
  readonly closed: boolean;
  readonly disabled: boolean;
  readonly onChange: (dueOn: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const today = useToday();
  const overdue = dueDate !== null && !closed && dueDate < today;
  const label = dueDate ? `Due ${formatDay(dueDate)}` : "Set due date";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        render={<Button size="xs" variant="outline" aria-label={dueDate ? label : undefined} />}
      >
        <CalendarIcon />
        {overdue ? <span className="text-warning-foreground">{label}</span> : label}
      </PopoverTrigger>
      <PopoverPopup align="start" padding="compact" aria-label="Choose a due date">
        <div className="flex w-64 flex-col gap-2">
          <Calendar
            size="sm"
            mode="single"
            {...(dueDate ? { selected: parseDay(dueDate), defaultMonth: parseDay(dueDate) } : {})}
            {...(weekStartsOn === undefined ? {} : { weekStartsOn })}
            onSelect={(selected: Date | undefined) => {
              setOpen(false);
              const next = selected ? localDate(0, selected) : null;
              if (next !== dueDate) onChange(next);
            }}
          />
          {dueDate ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setOpen(false);
                onChange(null);
              }}
            >
              Clear due date
            </Button>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

const DEFAULT_WAIT_DAYS = 3;
// The CRM wants a future time; a check-back day means the start of that working day.
const CHECK_BACK_HOUR = 9;

/** "Waiting on…": a reason and a check-back day; the issue leaves the queue until then. */
function WaitingButton({
  issue,
  disabled,
  onSave,
}: {
  readonly issue: CrmIssue;
  readonly disabled: boolean;
  readonly onSave: (checkpointAt: string | null, waitingFor: string | null) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const today = useToday();
  const waiting = issue.checkpointAt ? formatDay(issue.checkpointAt) : null;
  const savedDay = () =>
    issue.checkpointAt
      ? localDate(0, new Date(issue.checkpointAt))
      : localDate(DEFAULT_WAIT_DAYS, parseDay(today));
  const [reason, setReason] = useState("");
  const [day, setDay] = useState(savedDay);

  const openWith = (next: boolean) => {
    if (next) {
      setReason(issue.waitingFor ?? "");
      setDay(savedDay());
    }
    setOpen(next);
  };

  const submit = async () => {
    if (reason.trim().length === 0) return;
    const at = parseDay(day);
    at.setHours(CHECK_BACK_HOUR);
    setOpen(false);
    await onSave(at.toISOString(), reason.trim());
  };

  return (
    <Popover open={open} onOpenChange={openWith}>
      <PopoverTrigger disabled={disabled} render={<Button size="sm" variant="outline" />}>
        <HourglassIcon />
        {waiting ? `Waiting · ${waiting}` : "Waiting on…"}
      </PopoverTrigger>
      <PopoverPopup align="end" aria-label="Wait on someone">
        <form
          className="flex w-64 flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Label className="flex flex-col items-stretch">
            Waiting on
            <Input
              size="sm"
              autoFocus
              placeholder="A reply from the customer…"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Label>
          <div className="flex flex-col gap-1.5">
            <span className="font-medium text-sm">Check back</span>
            <Calendar
              size="sm"
              mode="single"
              required
              selected={parseDay(day)}
              defaultMonth={parseDay(day)}
              {...(weekStartsOn === undefined ? {} : { weekStartsOn })}
              disabled={{ before: parseDay(localDate(1, parseDay(today))) }}
              onSelect={(selected: Date) => setDay(localDate(0, selected))}
            />
          </div>
          <div className="flex items-center justify-end gap-1.5">
            {issue.checkpointAt ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setOpen(false);
                  void onSave(null, null);
                }}
              >
                Stop waiting
              </Button>
            ) : null}
            <Button type="submit" size="sm" disabled={reason.trim().length === 0}>
              {issue.checkpointAt ? "Update" : "Wait"}
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
  );
}

/** Starts an agent thread that works the issue and reports back as an issue comment. */
function HandToAgentButton({
  issue,
  companies,
}: {
  readonly issue: CrmIssue;
  readonly companies: ReadonlyArray<CrmCompany>;
}) {
  const ask = useAskThread();
  const [starting, setStarting] = useState(false);

  const handOff = async () => {
    if (starting) return;
    setStarting(true);
    const comments = await listIssueComments(issue.id).then(
      (page) => page.nodes,
      () => null,
    );
    const title = `${issue.identifier} ${issue.title}`;
    await ask(
      {
        id: `crm-issue:${issue.id}`,
        kind: "issue",
        title,
        context: handoffContext(issue, companies, comments),
      },
      `Work on ${issue.identifier}: ${issue.title}`,
      { rules: handoffRules(issue.identifier), title },
    );
    setStarting(false);
  };

  return (
    <Button size="sm" variant="outline" disabled={starting} onClick={() => void handOff()}>
      {starting ? <Spinner size="sm" tone="muted" /> : <BotIcon />}
      Hand to agent
    </Button>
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
  if (data.people.length === 0 && data.drafts.length === 0) return null;
  return (
    <HomeSection title="Linked">
      <CrmList>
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
      <div className="flex items-center justify-end gap-2">
        <span className="text-muted-foreground text-xs">
          <Kbd>{SUBMIT_SHORTCUT}</Kbd> to send
        </span>
        <Button type="submit" size="sm" disabled={posting || body.trim().length === 0}>
          {posting ? <Spinner size="sm" /> : null}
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
