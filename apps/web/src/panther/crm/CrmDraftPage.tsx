import { EllipsisIcon, EyeIcon, PencilIcon, SendIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { IconAction } from "../ui/IconAction";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { toastManager } from "../../components/ui/toast";
import { useNowMinute } from "../../hooks/useNowMinute";
import { randomUUID } from "../../lib/utils";
import { connectAccount, reloadConnections, useConnections } from "../connections/connections";
import { reloadHomeAttention } from "../home/homeData";
import { HomeSection } from "../home/HomeSection";
import { PantherLink, usePantherPathParam } from "../panel/pantherRouter";
import { PageRefreshButton, TitlecatQueryView } from "../PantherPage";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { titlecatErrorCode, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { useTitlecatQuery } from "../useTitlecatQuery";
import {
  discardDraft,
  getDraft,
  reconcileDraftSend,
  saveDraft,
  sendDraft,
  type CrmDraft,
} from "./crmApi";
import { reloadCrmLists } from "./crmData";
import { CrmDraftBody } from "./CrmDraftBody";
import { CrmDraftChanges } from "./CrmDraftChanges";
import {
  draftPlaceholders,
  fillPlaceholder,
  isClosedState,
  type DraftPlaceholder,
} from "./crmModel";
import { CRM_LINK_CLASS, CrmPage } from "./CrmParts";
import { errorMessage } from "../errorMessage";

/** `/crm/drafts/$draftId`: review, fill and send an email Kit or a teammate drafted. */
export function CrmDraftPage() {
  const draftId = usePantherPathParam("/crm/drafts/");
  const detail = useTitlecatQuery(`crm-draft:${draftId}`, (signal) => getDraft(draftId, signal));
  if (detail.status === "ready") {
    return <DraftReview key={detail.data.draft.id} initial={detail.data} reload={detail.reload} />;
  }
  return (
    <CrmPage title="Review draft" actions={<PageRefreshButton onClick={detail.reload} />}>
      <TitlecatQueryView state={detail}>{() => null}</TitlecatQueryView>
    </CrmPage>
  );
}

type Confirm = "send" | "discard" | "refresh" | null;
type DraftDetail = Awaited<ReturnType<typeof getDraft>>;

function pendingAttempt(draft: CrmDraft) {
  const attempt = draft.sendAttempt;
  return attempt && ["claimed", "submitting", "unknown", "accepted"].includes(attempt.state)
    ? attempt
    : null;
}

function DraftReview({
  initial,
  reload,
}: {
  readonly initial: DraftDetail;
  readonly reload: () => void;
}) {
  const { issue, company, workItem, writesEnabled, sendDriver } = initial;
  const connections = useConnections();
  const employee = connections.status === "ready" ? connections.data.employee.toLowerCase() : null;
  const google = connections.status === "ready" ? connections.data.google : null;
  const now = Date.parse(`${useNowMinute()}Z`);
  const [draft, setDraft] = useState(initial.draft);
  const [newer, setNewer] = useState<CrmDraft | null>(null);
  const [unknown, setUnknown] = useState(false);
  const [changes, setChanges] = useState<readonly string[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const attempt = pendingAttempt(draft);
  const uncertain = unknown || attempt !== null || draft.status === "sending";
  const [subject, setSubject] = useState(draft.subject ?? "");
  const [body, setBody] = useState(draft.bodyText ?? "");
  const [editing, setEditing] = useState(false);
  const [fromEmail, setFromEmail] = useState(draft.sender.email);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  // One id per send attempt. A check after a transport failure must keep the original ID.
  const [requestId, setRequestId] = useState(() => randomUUID());
  const bodyChanged = body !== (draft.bodyText ?? "");
  const subjectChanged = subject !== (draft.subject ?? "");
  const dirty = subjectChanged || bodyChanged;
  const dryRun = sendDriver === "dry_run";
  const personal =
    dryRun ||
    (google?.connected &&
      !google.unavailable &&
      (!google.email || google.email.toLowerCase() === employee));
  // These are also checked by the server, which is authoritative for mailbox access.
  const senders = draft.senderOptions.map((sender) => ({
    value: sender.email,
    label: sender.name ? `${sender.name} <${sender.email}>` : sender.email,
    available:
      employee !== null &&
      (sender.email.toLowerCase() === employee
        ? personal
        : sender.email === "support@titlecat.com"),
  }));
  const senderAvailable = senders.some((sender) => sender.value === fromEmail && sender.available);
  const connectGoogle = employee === fromEmail.toLowerCase() && !personal && !google?.unavailable;
  const placeholders = draftPlaceholders([subject, body], draft.placeholderFormat);
  const canEdit =
    draft.canEdit && draft.status === "draft" && writesEnabled !== false && !uncertain;
  const blocked = busy || newer !== null;
  let sendBlocker: string | null = null;
  if (draft.canApproveRecipients !== true) {
    sendBlocker = "Ask the draft author or intended sender to approve the recipients.";
  } else if (sendDriver === "disabled") {
    sendBlocker = "Email delivery is disabled.";
  } else if (
    issue?.archivedAt ||
    isClosedState(issue?.state.type) ||
    workItem?.state === "closed"
  ) {
    sendBlocker = "Reopen the issue before sending.";
  } else if (
    workItem?.view === "waiting" ||
    (issue?.checkpointAt && Date.parse(issue.checkpointAt) > now)
  ) {
    sendBlocker = "Resume this task before sending.";
  } else if (changes.length > 0 && !reviewed) {
    sendBlocker = "Review the new messages before sending.";
  } else if (placeholders.length > 0) {
    sendBlocker = `Fill ${placeholders.length === 1 ? "the highlighted field" : `the ${placeholders.length} highlighted fields`} before sending.`;
  } else if (!subject.trim()) {
    sendBlocker = "Add a subject before sending.";
  } else if (!body.trim()) {
    sendBlocker = "Write a message before sending.";
  } else if (!senderAvailable) {
    sendBlocker = !employee
      ? connections.status === "error"
        ? "Couldn’t check your accounts."
        : "Checking available accounts…"
      : connectGoogle
        ? "Connect your Google account to send."
        : "Choose an available sending account.";
  }
  const canSend = canEdit && !blocked && !sendBlocker;
  const blockerId = useId();
  const adopt = (latest: CrmDraft, keepEdits = false) => {
    setDraft(latest);
    if (!keepEdits || !subjectChanged) setSubject(latest.subject ?? "");
    if (!keepEdits || !bodyChanged) setBody(latest.bodyText ?? "");
    if (newer) {
      setChanges([]);
      setReviewed(false);
    }
    if (newer || !latest.senderOptions.some((sender) => sender.email === fromEmail)) {
      setFromEmail(latest.sender.email);
    }
    setNewer(null);
  };

  const refresh = async () => {
    if (busy) return;
    if (dirty) {
      setConfirm("refresh");
      return;
    }
    if (!uncertain) {
      reload();
      return;
    }
    const epoch = titlecatSessionEpoch();
    setBusy(true);
    const latest = await getDraft(draft.id).catch(() => null);
    if (epoch !== titlecatSessionEpoch()) return;
    if (!latest) {
      setBusy(false);
      toastManager.add({ type: "warning", title: "Couldn’t check delivery. Try again." });
      return;
    }
    const current = pendingAttempt(latest.draft);
    if (current && current.approvedBy === employee) {
      // Reconciliation can only inspect an existing attempt. It can never submit an email.
      const result = await reconcileDraftSend({
        draftId: latest.draft.id,
        companyId: latest.draft.companyId ?? "",
        revision: current.draftRevision,
        requestId: current.id,
        personEmail: latest.draft.sender.email,
        fromEmail: current.from,
      }).catch(() => null);
      if (epoch !== titlecatSessionEpoch()) return;
      if (!result) {
        setBusy(false);
        toastManager.add({
          type: "warning",
          title: "Couldn’t verify delivery. Check Sent mail before trying again.",
        });
        return;
      }
    }
    setBusy(false);
    if (current || latest.draft.status !== "draft" || latest.draft.version !== draft.version) {
      reloadHomeAttention();
      reload();
      return;
    }
    adopt(latest.draft);
    setUnknown(false);
    toastManager.add({
      type: "info",
      title: "Still a draft",
      description: "Check Sent mail before trying again.",
    });
  };

  const fill = (placeholder: DraftPlaceholder, value: string) => {
    setSubject((current) => fillPlaceholder(current, placeholder.marker, value, false));
    setBody((current) => fillPlaceholder(current, placeholder.marker, value, false));
  };

  const persist = async () => {
    if (!dirty) return draft;
    const epoch = titlecatSessionEpoch();
    // The CRM edits just the message text, preserving the existing signature and quoted mail.
    const result = await saveDraft(draft.id, draft.version, {
      subject,
      ...(bodyChanged ? { bodyText: body } : {}),
    }).then(
      (response) => response,
      (error: unknown) => ({ error }),
    );
    if (epoch !== titlecatSessionEpoch()) return null;
    if ("draft" in result) {
      adopt(result.draft);
      reloadHomeAttention();
      return result.draft;
    }
    if (titlecatErrorCode(result.error) === "conflict") {
      const current = await getDraft(draft.id).catch(() => null);
      if (epoch !== titlecatSessionEpoch()) return null;
      if (current) {
        setNewer(current.draft);
        return null;
      }
    }
    toastManager.add({
      type: "error",
      title: "Couldn’t save the draft",
      description: errorMessage(result.error),
    });
    return null;
  };

  const save = async () => {
    if (!canEdit || blocked || !dirty) return;
    setBusy(true);
    const saved = await persist();
    setBusy(false);
    if (!saved) return;
    setEditing(false);
    toastManager.add({ type: "success", title: "Draft saved" });
  };

  const send = async () => {
    setConfirm(null);
    if (!canSend) return;
    const epoch = titlecatSessionEpoch();
    setBusy(true);
    const saved = await persist();
    if (epoch !== titlecatSessionEpoch()) return;
    if (!saved) {
      setBusy(false);
      return;
    }
    if (
      saved.id !== draft.id ||
      saved.canApproveRecipients !== true ||
      saved.status !== "draft" ||
      saved.sender.email !== draft.sender.email ||
      !saved.senderOptions.some((sender) => sender.email === fromEmail) ||
      !saved.canEdit ||
      saved.to !== draft.to ||
      saved.cc !== draft.cc ||
      saved.bcc !== draft.bcc ||
      saved.signatureHtml !== draft.signatureHtml ||
      saved.attachments.length !== draft.attachments.length ||
      saved.attachments.some(
        (file, index) =>
          file.id !== draft.attachments[index]?.id || file.name !== draft.attachments[index]?.name,
      )
    ) {
      setBusy(false);
      toastManager.add({ type: "warning", title: "Review the updated draft before sending." });
      return;
    }
    const result = await sendDraft(
      {
        draftId: saved.id,
        companyId: saved.companyId ?? "",
        revision: saved.version,
        requestId,
        personEmail: saved.sender.email,
        fromEmail,
      },
      reviewed ? changes.at(-1) : undefined,
    ).catch((error: unknown) => {
      const status = titlecatErrorStatus(error);
      return {
        state:
          status !== null && status >= 400 && status < 500 && status !== 408
            ? ("not_started" as const)
            : ("unknown" as const),
        message: errorMessage(error),
      };
    });
    if (epoch !== titlecatSessionEpoch()) return;
    setBusy(false);
    setEditing(false);
    reloadHomeAttention();
    if (result.state === "unknown" || result.state === "pending") {
      setUnknown(true);
      return;
    }
    setRequestId(randomUUID());
    if ("newMessages" in result && result.newMessages?.length) {
      setChanges(result.newMessages.map((message) => message.id));
      setReviewed(false);
      toastManager.add({ type: "warning", title: "New mail arrived. Review it before sending." });
      return;
    }
    toastManager.add(
      result.state === "sent"
        ? { type: "success", title: "Email sent", description: result.message }
        : {
            type: dryRun ? "info" : "error",
            title: dryRun ? "Test send" : "Email wasn’t sent",
            description: result.message,
          },
    );
    // Provider refusals and interrupted submissions also advance the draft revision.
    reload();
  };

  const discard = async () => {
    setConfirm(null);
    if (!canEdit || blocked) return;
    const epoch = titlecatSessionEpoch();
    setBusy(true);
    const error = await discardDraft(draft.id, draft.version).then(
      () => null,
      (failure: unknown) => failure,
    );
    if (epoch !== titlecatSessionEpoch()) return;
    setBusy(false);
    if (error !== null) {
      toastManager.add({
        type: "error",
        title: "Couldn’t discard the draft",
        description: errorMessage(error),
      });
      return;
    }
    toastManager.add({ type: "success", title: "Draft discarded" });
    reload();
    reloadCrmLists();
    reloadHomeAttention();
  };

  return (
    <CrmPage
      title="Review draft"
      actions={<PageRefreshButton disabled={busy} onClick={() => void refresh()} />}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm empty:hidden">
          {!canEdit ? (
            <Badge variant="secondary">
              {draft.status === "draft" ? "Read only" : draft.status}
            </Badge>
          ) : null}
          {company ? (
            <PantherLink
              to="/crm/companies/$companyId"
              params={{ companyId: company.id }}
              className={CRM_LINK_CLASS}
            >
              {company.name}
            </PantherLink>
          ) : null}
          {issue ? (
            <PantherLink
              to="/crm/issues/$issueId"
              params={{ issueId: issue.id }}
              className={CRM_LINK_CLASS}
            >
              {issue.identifier} {issue.title}
            </PantherLink>
          ) : null}
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2 border-t pt-3 text-sm [&>dt]:text-muted-foreground [&>dt]:text-xs [&>dd]:wrap-anywhere">
          <dt>From</dt>
          <dd>
            {canEdit ? (
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <Select
                    modal={false}
                    disabled={blocked}
                    value={fromEmail}
                    items={senders}
                    onValueChange={(next) => {
                      if (typeof next === "string") setFromEmail(next);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label="Send from" title={fromEmail}>
                      <SelectValue>{fromEmail}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="start" alignItemWithTrigger={false}>
                      {senders.map((sender) => (
                        <SelectItem
                          key={sender.value}
                          value={sender.value}
                          disabled={!sender.available}
                        >
                          {sender.label}
                          {sender.available ? "" : " · Unavailable"}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
                {connections.status === "error" || google?.unavailable ? (
                  <Button size="sm" variant="outline" onClick={reloadConnections}>
                    Check accounts
                  </Button>
                ) : null}
                {connectGoogle && sendDriver !== "disabled" ? (
                  <Button size="sm" variant="outline" onClick={() => void connectAccount("google")}>
                    Connect Google
                  </Button>
                ) : null}
              </div>
            ) : (
              (draft.sendAttempt?.from ?? draft.sender.email)
            )}
          </dd>
          {employee && employee !== draft.sender.email ? (
            <>
              <dt>Drafted for</dt>
              <dd>{draft.sender.email}</dd>
            </>
          ) : null}
          <dt>To</dt>
          <dd>{draft.to || "No recipients"}</dd>
          {draft.cc ? (
            <>
              <dt>Cc</dt>
              <dd>{draft.cc}</dd>
            </>
          ) : null}
          {draft.bcc ? (
            <>
              <dt>Bcc</dt>
              <dd>{draft.bcc}</dd>
            </>
          ) : null}
          <dt>Subject</dt>
          <dd>
            {canEdit ? (
              <Input
                size="sm"
                aria-label="Subject"
                value={subject}
                disabled={blocked}
                maxLength={998}
                onChange={(event) => setSubject(event.target.value)}
              />
            ) : (
              <h2 className="text-lg font-semibold tracking-tight">{subject || "(no subject)"}</h2>
            )}
          </dd>
        </dl>
        {draft.sendAttempt ? (
          <p className="text-muted-foreground text-sm">{draft.sendAttempt.message}</p>
        ) : null}
      </div>

      {uncertain ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-md border-s-2 border-warning bg-warning/10 p-3 text-sm"
        >
          <span className="min-w-[min(100%,14rem)] flex-1">
            {attempt && employee && attempt.approvedBy !== employee
              ? `${attempt.approvedBy} started this send. Ask them to verify delivery.`
              : "Delivery is unconfirmed. Check the draft status before trying again."}
          </span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void refresh()}>
            Check delivery
          </Button>
        </div>
      ) : null}
      {changes.length > 0 && !uncertain ? (
        <CrmDraftChanges
          disabled={blocked}
          ids={changes}
          threadId={draft.threadId}
          reviewed={reviewed}
          onReviewed={() => setReviewed(!reviewed)}
        />
      ) : null}
      {newer ? (
        <section
          aria-label="Draft conflict"
          className="flex flex-col gap-3 rounded-md border-s-2 border-warning bg-warning/10 p-3 text-sm"
        >
          <p role="alert">
            This draft changed. Your edits are still below. Review the saved version before
            continuing.
          </p>
          <div className="flex flex-col gap-1 wrap-anywhere text-muted-foreground text-xs">
            <p>
              To {newer.to}
              {newer.cc ? ` · Cc ${newer.cc}` : ""}
              {newer.bcc ? ` · Bcc ${newer.bcc}` : ""}
            </p>
            <p className="font-medium text-foreground">{newer.subject}</p>
          </div>
          <p className="max-h-52 overflow-auto whitespace-pre-wrap wrap-anywhere">
            {newer.bodyText}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={reload}>
              Use saved version
            </Button>
            {newer.canEdit ? (
              <Button size="sm" onClick={() => adopt(newer, true)}>
                Keep my edits
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}
      {placeholders.length > 0 && canEdit && !blocked ? (
        <HomeSection title="Needs your input">
          <div className="flex flex-col gap-3 border-t border-border/70 pt-3">
            {placeholders.map((placeholder) => (
              <PlaceholderField key={placeholder.marker} placeholder={placeholder} onFill={fill} />
            ))}
          </div>
        </HomeSection>
      ) : null}

      <CrmDraftBody
        draft={draft}
        body={body}
        editing={editing && canEdit}
        disabled={busy}
        onChange={setBody}
      />

      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          <IconAction
            label={editing ? "Preview" : "Edit text"}
            disabled={busy}
            onClick={() => setEditing((value) => !value)}
          >
            {editing ? <EyeIcon /> : <PencilIcon />}
          </IconAction>
          <Menu>
            <MenuTrigger render={<IconAction label="More draft actions" />}>
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="start">
              <MenuItem
                variant="destructive"
                disabled={blocked}
                onClick={() => setConfirm("discard")}
              >
                <Trash2Icon />
                Discard draft
              </MenuItem>
            </MenuPopup>
          </Menu>
          {sendBlocker ? (
            <span
              id={blockerId}
              role="status"
              className="order-last w-full text-muted-foreground text-xs @2xl/crm:order-none @2xl/crm:w-auto @2xl/crm:flex-1 @2xl/crm:text-end"
            >
              {sendBlocker}
            </span>
          ) : null}
          <div className="ms-auto flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!dirty || blocked}
              onClick={() => void save()}
            >
              Save
            </Button>
            <Button
              size="sm"
              disabled={!canSend}
              aria-describedby={sendBlocker ? blockerId : undefined}
              onClick={() => setConfirm("send")}
            >
              <SendIcon aria-hidden className="hidden @sm/crm:block" />
              {dryRun ? "Test send…" : "Send…"}
            </Button>
          </div>
        </div>
      ) : null}

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm === "discard"
                ? "Discard this draft?"
                : confirm === "refresh"
                  ? "Discard unsaved edits?"
                  : dryRun
                    ? "Test email delivery?"
                    : "Send this email?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <span className="block max-h-[42dvh] overflow-auto wrap-anywhere">
                {confirm === "discard"
                  ? "The draft and your edits will be discarded."
                  : confirm === "refresh"
                    ? "Refresh replaces your edits with the latest saved version."
                    : `${dryRun ? "This is a test. No email will be delivered. " : ""}“${subject}” from ${fromEmail} to ${draft.to}${draft.cc ? `, Cc ${draft.cc}` : ""}${draft.bcc ? `, Bcc ${draft.bcc}` : ""}.${dirty ? " Your edits are saved first." : ""}`}
                {confirm === "send" && draft.attachments.length
                  ? ` Attachments include ${draft.attachments.map((file) => file.name).join(", ")}.`
                  : null}
                {confirm === "send" && draft.signatureHtml && fromEmail !== draft.sender.email
                  ? " The original signature stays in the message."
                  : null}
                {confirm === "send" && reviewed ? " You’ve reviewed the new mail." : null}
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            {confirm === "discard" ? (
              <Button variant="destructive" onClick={() => void discard()}>
                Discard
              </Button>
            ) : confirm === "refresh" ? (
              <Button onClick={reload}>Refresh draft</Button>
            ) : (
              <Button disabled={!canSend} onClick={() => void send()}>
                {dryRun ? "Test send" : "Send email"}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </CrmPage>
  );
}

function PlaceholderField({
  placeholder,
  onFill,
}: {
  readonly placeholder: DraftPlaceholder;
  readonly onFill: (placeholder: DraftPlaceholder, value: string) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <form
      className="flex flex-col gap-1.5 @lg/crm:flex-row @lg/crm:items-center @lg/crm:gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim()) onFill(placeholder, value.trim());
      }}
    >
      <mark className="rounded-sm bg-warning/16 px-1 text-sm text-warning-foreground @lg/crm:w-56 @lg/crm:shrink-0 wrap-anywhere">
        {placeholder.prompt}
      </mark>
      <div className="flex min-w-0 flex-1 gap-2">
        <Input
          size="sm"
          aria-label={placeholder.prompt}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <Button type="submit" size="sm" variant="outline" disabled={!value.trim()}>
          Fill
        </Button>
      </div>
    </form>
  );
}
