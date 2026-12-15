import {
  Building2Icon,
  ChevronDownIcon,
  CircleDotIcon,
  EllipsisIcon,
  FilePenLineIcon,
  RotateCwIcon,
  UserPlusIcon,
  WorkflowIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { Spinner } from "../../components/ui/spinner";
import { errorMessage } from "../errorMessage";
import {
  type AutomationResponse,
  reloadWork,
  type SupportAction,
  updateSupport,
  type WorkPage,
  workQueryKey,
} from "../home/workApi";
import { useKitClock } from "../home/workData";
import {
  kitHasCurrentVersion,
  kitPauseReason,
  supportActionLabel,
  supportActions,
  supportStatusLabel,
  workTime,
} from "../home/workLogic";
import { PantherLink } from "../panel/pantherRouter";
import { usePerson } from "../people/peopleDirectory";
import { titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { IconAction } from "../ui/IconAction";
import { useSharedTitlecatData } from "../useTitlecatQuery";
import type { ReplyDraft, SupportCase } from "./sharedMailApi";

interface ContextProps {
  readonly item: SupportCase | undefined;
  readonly drafts: readonly ReplyDraft[] | undefined;
  readonly onChange: () => void;
  readonly onChanging?: (changing: boolean) => void;
  readonly onReload: () => void;
  readonly onResume: (id: string) => void;
}

export function SupportContext(props: ContextProps) {
  const { item, drafts, onResume } = props;
  return (
    <>
      {item ? <CaseControls key={`${item.id}:${item.version}`} {...props} item={item} /> : null}
      {item ? <KitReplyNote item={item} /> : null}
      {drafts?.length ? <ReplyDrafts drafts={drafts} onResume={onResume} /> : null}
    </>
  );
}

function ReplyDrafts({
  drafts,
  onResume,
}: {
  readonly drafts: readonly ReplyDraft[];
  readonly onResume: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const [now] = useState(() => new Date());
  const shown = all ? drafts : drafts.slice(0, 2);
  return (
    <section aria-label="Your Support drafts" className="divide-y divide-border border-b">
      {shown.map((draft) => {
        const updated = workTime(draft.updatedAt, now);
        return (
          <div className="flex min-h-14 flex-wrap items-center gap-2 py-2" key={draft.id}>
            <div className="min-w-24 flex-1 text-sm">
              <p className="font-medium wrap-anywhere">
                {draft.pending ? "Delivery unconfirmed" : "Your draft reply"}
                {updated ? (
                  <span className="font-normal text-muted-foreground text-xs"> · {updated}</span>
                ) : null}
              </p>
              {drafts.length > 1 && draft.subject ? (
                <p className="line-clamp-2 text-muted-foreground text-xs wrap-anywhere">
                  {draft.subject}
                </p>
              ) : null}
            </div>
            <IconAction
              label={draft.pending ? "Check delivery" : "Resume draft"}
              onClick={() => onResume(draft.id)}
            >
              {draft.pending ? <RotateCwIcon /> : <FilePenLineIcon />}
            </IconAction>
          </div>
        );
      })}
      {drafts.length > 2 ? (
        <div className="flex min-h-11 items-center">
          <Button size="xs" variant="ghost-muted" onClick={() => setAll(!all)}>
            {all ? "Show fewer drafts" : `Show all ${drafts.length} drafts`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function CaseControls({
  item: current,
  drafts,
  onChange,
  onChanging,
  onReload,
}: ContextProps & { readonly item: SupportCase }) {
  const assignee = usePerson(current.ownerId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const actions = supportActions(current);
  const [now] = useState(() => new Date());
  const due = current.status === "resolved" ? null : workTime(current.nextActionDue, now);
  const pending = drafts?.some((draft) => draft.pending);
  const apply = (action: SupportAction) => {
    if (busy) return;
    setBusy(true);
    onChanging?.(true);
    setError(null);
    void updateSupport(current, action).then(
      () => {
        onChange();
        onReload();
      },
      (cause: unknown) => {
        const conflict = titlecatErrorStatus(cause) === 409;
        setBusy(conflict);
        onChanging?.(conflict);
        if (conflict) {
          reloadWork();
          setError("This case changed. Refresh it before updating.");
        } else {
          setError(errorMessage(cause));
        }
      },
    );
  };

  return (
    <section
      aria-label="Support case"
      className="flex flex-col gap-1.5 border-b py-3 text-muted-foreground text-xs wrap-anywhere"
    >
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        <div className="flex min-w-32 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <Badge variant={current.mine ? "info" : "secondary"}>{supportStatusLabel(current)}</Badge>
          <span className="text-foreground text-sm wrap-anywhere">
            {current.mine
              ? "Assigned to you"
              : current.ownerId
                ? `Assigned to ${assignee?.name ?? current.ownerId}`
                : "Unassigned"}
          </span>
          {due ? <span>Follow up {due}</span> : null}
        </div>
        {actions.includes("claim") ? (
          <IconAction
            label="Claim"
            tooltip="Claim this case"
            disabled={busy}
            onClick={() => apply("claim")}
          >
            {busy && !error ? <Spinner size="sm" /> : <UserPlusIcon />}
          </IconAction>
        ) : actions.length > 0 ? (
          <Menu>
            <MenuTrigger disabled={busy} render={<IconAction label="Update case" />}>
              {busy && !error ? <Spinner size="sm" /> : <EllipsisIcon />}
            </MenuTrigger>
            <MenuPopup align="end">
              {actions.map((action) => (
                <MenuItem key={action} density="touch" onClick={() => apply(action)}>
                  {supportActionLabel(current, action)}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      {current.deliveryPending || pending ? (
        <div className="flex flex-wrap items-center gap-2 text-warning-foreground">
          {pending
            ? "Check delivery before replying again."
            : "Delivery is unconfirmed. Ask the sender to check delivery before replying."}
          <Button size="xs" variant="outline" onClick={onReload} disabled={busy}>
            Refresh case
          </Button>
        </div>
      ) : !current.mine ? (
        <p>
          {current.ownerId
            ? "Only the owner can reply. Ask them to release this case so you can claim it."
            : "Claim this case to reply. Drafts are private."}
        </p>
      ) : null}
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive-foreground">
          {error}
          <Button size="xs" variant="outline" onClick={onReload}>
            Refresh case
          </Button>
        </div>
      ) : null}
      <div className="-ms-1 flex flex-wrap items-center gap-x-1 gap-y-0.5 pointer-coarse:gap-x-2 pointer-coarse:gap-y-3">
        <CaseLinks item={current} />
        <Button
          size="compact"
          variant="ghost-muted"
          render={<PantherLink to="/home" search={{ view: "automations" }} />}
        >
          <WorkflowIcon className="size-4" /> Kit status
        </Button>
        <KitActivity item={current} />
      </div>
    </section>
  );
}

function KitReplyNote({ item }: { readonly item: SupportCase }) {
  const note = item.kitReplyNote;
  if (!note || note.caseId !== item.id || note.version < 1 || note.version > item.version)
    return null;
  const earlier = note.version !== item.version;
  return (
    <details className="group/note border-b text-sm">
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-0.5 py-2 outline-ring hover:text-info-foreground focus-visible:outline-2">
        <span className="flex items-center gap-1.5 font-medium">
          <ChevronDownIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground group-open/note:rotate-180"
          />
          Review Kit’s proposed reply
        </span>
        <span className="text-muted-foreground text-xs @max-sm/reader:ps-5.5">
          Unsent note{earlier ? " · Earlier case version" : ""}
        </span>
      </summary>
      <div className="space-y-2 pb-3 ps-5.5">
        <p className="text-muted-foreground text-xs">
          Saved as a case note on {new Date(note.createdAt).toLocaleString()}.
          {earlier ? " The case has changed since then. Check the latest messages first." : ""}
        </p>
        <p className="max-h-64 overflow-y-auto whitespace-pre-wrap text-sm leading-6 wrap-anywhere">
          {note.body}
        </p>
      </div>
    </details>
  );
}

function CaseLinks({ item }: { readonly item: SupportCase }) {
  const issues =
    item.issues ?? item.issueIds?.map((id) => ({ id, identifier: null, title: "" })) ?? [];
  return (
    <>
      {item.companyId ? (
        <Button
          className="min-w-0 max-w-full"
          size="compact"
          variant="ghost"
          render={
            <PantherLink to="/crm/companies/$companyId" params={{ companyId: item.companyId }} />
          }
        >
          <Building2Icon className="size-4" />
          <span className="truncate">{item.companyName || "Open company"}</span>
        </Button>
      ) : null}
      {issues.map(({ id, identifier, title }, i) => (
        <Button
          key={id}
          className="min-w-0 max-w-full"
          size="compact"
          variant="ghost"
          render={<PantherLink to="/crm/issues/$issueId" params={{ issueId: id }} />}
        >
          <CircleDotIcon className="size-4" />
          <span className="truncate">
            {[identifier, title].filter(Boolean).join(" · ") ||
              (issues.length === 1 ? "Open linked issue" : `Open linked issue ${i + 1}`)}
          </span>
        </Button>
      ))}
    </>
  );
}

const KIT_ACTIVITY = {
  pending: "Kit check pending",
  queued: "Kit check queued",
  running: "Kit is checking this case",
  waiting: "Kit is waiting",
  backoff: "Kit will retry",
  assessed: "Kit checked this case",
  held: "Kit paused",
};

function KitActivity({ item }: { readonly item: SupportCase }) {
  // Opening a conversation reuses Home's current observation without querying Kit.
  const automation = useSharedTitlecatData<AutomationResponse>(workQueryKey("automation"));
  const attention = useSharedTitlecatData<WorkPage>(workQueryKey("attention"));
  const kit = automation?.supportEnabled ? automation.automation : null;
  const cases = kit?.enabled && kit.state !== "unavailable" ? kit.cases : undefined;
  const queue = attention?.supportEnabled ? attention.cases : undefined;
  const now = useKitClock(cases);
  const queueTime = useKitClock(queue);
  const observed = cases?.find(
    (row) => row.id === item.id && row.version === item.version && kitHasCurrentVersion(row, now),
  );
  const queued = queue?.find(
    (row) =>
      row.id === item.id && row.version === item.version && kitHasCurrentVersion(row, queueTime),
  );
  const recent =
    observed && queued && Date.parse(queued.observedAt!) > Date.parse(observed.observedAt!)
      ? queued
      : (observed ?? queued);
  if (recent) {
    const reason = kitPauseReason(recent);
    if (reason) return <span className="basis-full">{reason}</span>;
    if (recent === observed) return <span>{KIT_ACTIVITY[observed.state]}</span>;
    if (attention?.inProgressIds?.includes(recent.id))
      return <span>Kit is checking this case</span>;
  }
  const action = item.lastKitAction;
  if (!action) return null;
  const label =
    action.action === "note_added"
      ? "Kit added a note"
      : action.action === "updated"
        ? "Kit updated the status"
        : "Kit updated the case";
  const when = workTime(action.occurredAt, new Date(now));
  return <span>{when ? `${label} · ${when}` : label}</span>;
}
