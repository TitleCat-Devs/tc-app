import { Link, useParams } from "@tanstack/react-router";
import { EllipsisIcon, PaperclipIcon, PencilIcon, SendIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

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
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { randomUUID } from "../../lib/utils";
import { reloadHome } from "../home/homeData";
import { HomeSection } from "../home/HomeSection";
import { MailHtmlFrame } from "../mail/MailHtmlFrame";
import { prepareMailHtml } from "../mail/mailHtml";
import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { useTitlecatQuery } from "../useTitlecatQuery";
import {
  discardDraft,
  getDraft,
  saveDraft,
  sendDraft,
  type CrmCompany,
  type CrmDraft,
  type CrmIssue,
} from "./crmApi";
import { reloadCrmLists } from "./crmData";
import { CRM_REASON } from "./CrmIssuesPage";
import {
  draftPlaceholders,
  fillPlaceholder,
  splitPlaceholders,
  type DraftPlaceholder,
} from "./crmModel";
import { AssistantSlot, CrmPageBody, Fact } from "./CrmParts";

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** `/crm/drafts/$draftId`: review, fill and send an email Kit or a teammate drafted. */
export function CrmDraftPage() {
  const draftId = useParams({
    from: "/_chat/crm/drafts/$draftId",
    select: (params) => params.draftId,
  });
  const detail = useTitlecatQuery(`crm-draft:${draftId}`, (signal) => getDraft(draftId, signal));
  return (
    <PantherPage
      title="Review draft"
      actions={
        <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={detail.reload}>
          <RefreshIcon size="md" />
        </Button>
      }
    >
      <CrmPageBody>
        <TitlecatQueryView state={detail} reason={CRM_REASON}>
          {(data) => (
            <DraftReview
              key={data.draft.id}
              draft={data.draft}
              issue={data.issue}
              company={data.company}
              reload={detail.reload}
            />
          )}
        </TitlecatQueryView>
      </CrmPageBody>
    </PantherPage>
  );
}

type Confirm = "send" | "discard" | null;

function DraftReview({
  draft,
  issue,
  company,
  reload,
}: {
  readonly draft: CrmDraft;
  readonly issue: CrmIssue | null;
  readonly company: CrmCompany | null;
  readonly reload: () => void;
}) {
  const html = draft.bodyHtml !== null;
  const savedBody = draft.bodyHtml ?? draft.bodyText ?? "";
  const savedSubject = draft.subject ?? "";
  const [subject, setSubject] = useState(savedSubject);
  const [body, setBody] = useState(savedBody);
  const [editing, setEditing] = useState(false);
  const [fromEmail, setFromEmail] = useState(draft.sender.email);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  // One id per send attempt; the admin server treats a repeat as a retry of the same send.
  const [requestId, setRequestId] = useState(() => randomUUID());

  const dirty = subject !== savedSubject || body !== savedBody;
  const placeholders = draftPlaceholders([subject, body], draft.placeholderFormat);
  const pending = draft.sendAttempt !== null && draft.status === "sending";
  const canSend =
    draft.canEdit && !busy && placeholders.length === 0 && subject.trim().length > 0 && !pending;
  const sendBlocker = !draft.canEdit
    ? null
    : placeholders.length > 0
      ? `Fill ${placeholders.length === 1 ? "the highlighted field" : `the ${placeholders.length} highlighted fields`} before sending.`
      : subject.trim().length === 0
        ? "Add a subject before sending."
        : null;

  const fill = (placeholder: DraftPlaceholder, value: string) => {
    setSubject((current) => fillPlaceholder(current, placeholder.marker, value, false));
    setBody((current) => fillPlaceholder(current, placeholder.marker, value, html));
  };

  /** Saves edits and returns the revision to send, or null when saving failed. */
  const persist = async () => {
    if (!dirty) return draft.version;
    const result = await saveDraft(draft.id, draft.version, {
      subject,
      body,
      ...(draft.placeholderFormat === 1 ? { placeholderFormat: 1 as const } : {}),
    }).then(
      (response) => ({ ok: true as const, version: response.draft.version }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    if (result.ok) return result.version;
    toastManager.add(
      titlecatErrorStatus(result.error) === 409
        ? {
            type: "warning",
            title: "This draft changed",
            description:
              "Someone else saved it. Your edits are still here; saving again replaces their version.",
          }
        : {
            type: "error",
            title: "Couldn’t save the draft",
            description: errorMessage(result.error),
          },
    );
    reload();
    return null;
  };

  const save = async () => {
    setBusy(true);
    const version = await persist();
    setBusy(false);
    if (version === null) return;
    toastManager.add({ type: "success", title: "Draft saved" });
    reload();
  };

  const send = async () => {
    setConfirm(null);
    setBusy(true);
    const revision = await persist();
    if (revision === null) {
      setBusy(false);
      return;
    }
    const result = await sendDraft({
      draftId: draft.id,
      companyId: draft.companyId ?? "",
      revision,
      requestId,
      fromEmail,
    }).then(
      (response) => response,
      (error: unknown) => ({ state: "failed" as const, message: errorMessage(error) }),
    );
    setBusy(false);
    // A send that never started, or was refused, is safe to try again as a new attempt.
    if (result.state === "not_started" || result.state === "rejected") {
      setRequestId(randomUUID());
    }
    toastManager.add(
      result.state === "sent"
        ? { type: "success", title: "Email sent", description: result.message }
        : result.state === "pending"
          ? { type: "info", title: "Sending", description: result.message }
          : { type: "error", title: "The email wasn’t sent", description: result.message },
    );
    reload();
    reloadCrmLists();
    reloadHome();
  };

  const discard = async () => {
    setConfirm(null);
    setBusy(true);
    const error = await discardDraft(draft.id, draft.version).then(
      () => null,
      (failure: unknown) => failure,
    );
    setBusy(false);
    toastManager.add(
      error === null
        ? { type: "success", title: "Draft discarded" }
        : { type: "error", title: "Couldn’t discard the draft", description: errorMessage(error) },
    );
    reload();
    reloadCrmLists();
    reloadHome();
  };

  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate font-semibold text-xl tracking-tight">
            {subject || "(no subject)"}
          </h2>
          <Badge variant={draft.canEdit ? "info" : "secondary"}>
            {draft.canEdit ? "Draft" : draft.status}
          </Badge>
        </div>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Fact label="To">{draft.to || "No recipients"}</Fact>
          {draft.cc ? <Fact label="Cc">{draft.cc}</Fact> : null}
          {draft.bcc ? <Fact label="Bcc">{draft.bcc}</Fact> : null}
          {company ? (
            <Fact label="Company">
              <Link
                to="/crm/companies/$companyId"
                params={{ companyId: company.id }}
                className="underline-offset-2 hover:underline"
              >
                {company.name}
              </Link>
            </Fact>
          ) : null}
          {issue ? (
            <Fact label="Issue">
              <Link
                to="/crm/issues/$issueId"
                params={{ issueId: issue.id }}
                className="underline-offset-2 hover:underline"
              >
                {issue.identifier} {issue.title}
              </Link>
            </Fact>
          ) : null}
        </dl>
        {draft.sendAttempt ? (
          <p className="text-muted-foreground text-sm">{draft.sendAttempt.message}</p>
        ) : null}
      </div>

      <AssistantSlot kind="draft" id={draft.id} />

      {placeholders.length > 0 && draft.canEdit ? (
        <HomeSection
          title="Needs your input"
          description="Sending stays blocked until these are filled"
        >
          <div className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-xs/5">
            {placeholders.map((placeholder) => (
              <PlaceholderField key={placeholder.marker} placeholder={placeholder} onFill={fill} />
            ))}
          </div>
        </HomeSection>
      ) : null}

      <div className="flex flex-col gap-3">
        <Input
          size="sm"
          aria-label="Subject"
          placeholder="Subject"
          value={subject}
          disabled={!draft.canEdit || busy}
          onChange={(event) => setSubject(event.target.value)}
        />
        {editing && !html ? (
          <Textarea
            aria-label="Body"
            rows={14}
            value={body}
            disabled={busy}
            onChange={(event) => setBody(event.target.value)}
          />
        ) : (
          <DraftBody body={body} html={html} placeholderFormat={draft.placeholderFormat} />
        )}
        {draft.attachments.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5">
            {draft.attachments.map((file) => (
              <li key={file.id}>
                <Badge variant="outline" size="lg">
                  <PaperclipIcon />
                  {file.name}
                </Badge>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {draft.canEdit ? (
        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          <Select
            modal={false}
            value={fromEmail}
            items={draft.senderOptions.map((sender) => ({
              value: sender.email,
              label: sender.name ? `${sender.name} <${sender.email}>` : sender.email,
            }))}
            onValueChange={(next) => {
              if (typeof next === "string") setFromEmail(next);
            }}
          >
            <SelectTrigger size="sm" aria-label="Send from">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              {draft.senderOptions.map((sender) => (
                <SelectItem key={sender.email} value={sender.email}>
                  {sender.name ? `${sender.name} <${sender.email}>` : sender.email}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {html ? null : (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setEditing((value) => !value)}
            >
              <PencilIcon />
              {editing ? "Preview" : "Edit text"}
            </Button>
          )}
          <Menu>
            <MenuTrigger
              render={<Button size="icon-sm" variant="ghost" aria-label="More draft actions" />}
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="start">
              <MenuItem variant="destructive" disabled={busy} onClick={() => setConfirm("discard")}>
                <Trash2Icon />
                Discard draft
              </MenuItem>
            </MenuPopup>
          </Menu>
          <div className="min-w-0 flex-1" />
          {sendBlocker ? (
            <span className="text-muted-foreground text-xs">{sendBlocker}</span>
          ) : null}
          <Button size="sm" variant="outline" disabled={!dirty || busy} onClick={() => void save()}>
            Save
          </Button>
          <Button size="sm" disabled={!canSend} onClick={() => setConfirm("send")}>
            <SendIcon />
            Send…
          </Button>
        </div>
      ) : null}

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm === "discard" ? "Discard this draft?" : "Send this email?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "discard"
                ? "It won’t be sent, and Kit won’t suggest it again."
                : `“${subject}” goes to ${draft.to}${draft.cc ? `, cc ${draft.cc}` : ""} from ${fromEmail}.${dirty ? " Your edits are saved first." : ""}`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            {confirm === "discard" ? (
              <Button variant="destructive" onClick={() => void discard()}>
                Discard
              </Button>
            ) : (
              <Button onClick={() => void send()}>Send email</Button>
            )}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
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
      className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim()) onFill(placeholder, value.trim());
      }}
    >
      <mark className="rounded-sm bg-warning/16 px-1 text-sm text-warning-foreground sm:w-56 sm:shrink-0 sm:truncate">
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

const SHOW_IMAGES = { showRemoteImages: true, inlineImages: new Map<string, string>() } as const;

function DraftBody({
  body,
  html,
  placeholderFormat,
}: {
  readonly body: string;
  readonly html: boolean;
  readonly placeholderFormat: number;
}) {
  const parts = splitPlaceholders(body, placeholderFormat);
  if (html) {
    const marked = parts
      .map((part) => (part.placeholder ? `<mark>${part.text}</mark>` : part.text))
      .join("");
    return (
      <div className="overflow-hidden rounded-xl border bg-card p-4">
        <MailHtmlFrame prepared={prepareMailHtml(marked, SHOW_IMAGES)} />
      </div>
    );
  }
  return (
    <div className="whitespace-pre-wrap break-words rounded-xl border bg-card p-4 text-sm">
      {parts.map((part, index) =>
        part.placeholder ? (
          // oxlint-disable-next-line react/no-array-index-key -- parts are positional and rebuilt from the text
          <mark key={index} className="rounded-sm bg-warning/16 px-0.5 text-warning-foreground">
            {part.text}
          </mark>
        ) : (
          // oxlint-disable-next-line react/no-array-index-key -- parts are positional and rebuilt from the text
          <span key={index}>{part.text}</span>
        ),
      )}
    </div>
  );
}
