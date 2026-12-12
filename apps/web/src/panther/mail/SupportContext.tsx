import {
  Building2Icon,
  ChevronDownIcon,
  CircleDotIcon,
  FilePenLineIcon,
  WorkflowIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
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
    <section aria-label="Your Support drafts" className="divide-y rounded-xl border bg-muted/40">
      {shown.map((draft) => {
        const updated = workTime(draft.updatedAt, now);
        return (
          <div className="flex flex-wrap items-center gap-2 px-3 py-2" key={draft.id}>
            <FilePenLineIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-24 flex-1 text-sm">
              <p className="truncate font-medium">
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
            <Button size="sm" variant="outline" onClick={() => onResume(draft.id)}>
              {draft.pending ? "Check delivery" : "Resume draft"}
            </Button>
          </div>
        );
      })}
      {drafts.length > 2 ? (
        <div className="px-2 py-1">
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
  const only = actions.length === 1 ? actions[0] : undefined;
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
      className="flex flex-col gap-1.5 text-muted-foreground text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={current.mine ? "info" : "secondary"}>{supportStatusLabel(current)}</Badge>
        <span className="wrap-anywhere">
          {current.mine
            ? "Assigned to you"
            : current.ownerId
              ? `Assigned to ${assignee?.name ?? current.ownerId}`
              : "Unassigned"}
        </span>
        {due ? <span>Follow up {due}</span> : null}
        {only ? (
          <Button size="xs" variant="outline" disabled={busy} onClick={() => apply(only)}>
            {supportActionLabel(current, only)}
          </Button>
        ) : actions.length > 0 ? (
          <Menu>
            <MenuTrigger render={<Button size="xs" variant="outline" disabled={busy} />}>
              Update case <ChevronDownIcon />
            </MenuTrigger>
            <MenuPopup align="start">
              {actions.map((action) => (
                <MenuItem key={action} onClick={() => apply(action)}>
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
            : "Claim this case to reply. Each person keeps their own private drafts."}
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
      <div className="flex flex-wrap items-center gap-1.5">
        <CaseLinks item={current} />
        <Button
          size="xs"
          variant="ghost-muted"
          render={<PantherLink to="/home" search={{ view: "automations" }} />}
        >
          <WorkflowIcon /> Kit status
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
    <details className="rounded-xl border bg-muted/40 text-sm">
      <summary className="cursor-pointer rounded-xl px-3 py-2 font-medium">
        Review Kit’s proposed reply
        <span className="font-normal text-muted-foreground text-xs">
          {" · "}Unsent note{earlier ? " · Earlier case version" : ""}
        </span>
      </summary>
      <div className="space-y-2 px-3 pb-3">
        <p className="text-muted-foreground text-xs">
          Saved as a case note on {new Date(note.createdAt).toLocaleString()}.
          {earlier ? " The case has changed since then. Check the latest messages first." : ""}
        </p>
        <p className="max-h-64 overflow-y-auto whitespace-pre-wrap wrap-anywhere">{note.body}</p>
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
          size="xs"
          variant="outline"
          render={
            <PantherLink to="/crm/companies/$companyId" params={{ companyId: item.companyId }} />
          }
        >
          <Building2Icon />
          <span className="max-w-40 truncate">{item.companyName || "Open company"}</span>
        </Button>
      ) : null}
      {issues.map(({ id, identifier, title }, i) => (
        <Button
          key={id}
          size="xs"
          variant="outline"
          render={<PantherLink to="/crm/issues/$issueId" params={{ issueId: id }} />}
        >
          <CircleDotIcon />
          <span className="max-w-48 truncate">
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
