import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { useNowMinute } from "../../hooks/useNowMinute";
import { ItemAsk } from "../ai/ItemAsk";
import { connectAccount, useConnections } from "../connections/connections";
import { reloadHomeAttention } from "../home/homeData";
import { GmailDraftComposer } from "../mail/GmailDraftComposer";
import { loadGmailDraft } from "../mail/loadGmailDraft";
import { MailComposer } from "../mail/MailComposer";
import { useMailAccount } from "../mail/mailStore";
import { invalidateMailSync } from "../mail/mailSync";
import { usePantherPathParam } from "../panel/pantherRouter";
import { PageRefreshButton, TitlecatQueryView } from "../PantherPage";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { useTitlecatQuery } from "../useTitlecatQuery";
import {
  draftAttachmentUrl,
  getDraft,
  openCrmGmailDraft,
  reconcileDraftSend,
  type CrmDraft,
} from "./crmApi";
import { reloadCrmLists } from "./crmData";
import { CrmDraftContext, crmDraftWorkObject, draftReviewContext } from "./CrmDraftContext";
import { CrmDraftPreview } from "./CrmDraftPreview";
import { isClosedState } from "./crmModel";
import { CrmPage } from "./CrmParts";

export function CrmDraftPage() {
  const gt = useGT();
  const draftId = usePantherPathParam("/crm/drafts/");
  const detail = useTitlecatQuery(`crm-draft:${draftId}`, (signal) => getDraft(draftId, signal));
  return (
    <CrmPage
      title={gt`Review draft`}
      actions={
        <>
          {detail.status === "ready" && (
            <ItemAsk
              noun="draft"
              loadObjects={async () => [
                crmDraftWorkObject(detail.data, draftReviewContext(detail.data)),
              ]}
            />
          )}
          <PageRefreshButton onClick={detail.reload} />
        </>
      }
    >
      <TitlecatQueryView state={detail}>
        {(initial) => (
          <DraftReview key={initial.draft.id} initial={initial} reload={detail.reload} />
        )}
      </TitlecatQueryView>
    </CrmPage>
  );
}

function DraftReview({
  initial,
  reload,
}: {
  readonly initial: Awaited<ReturnType<typeof getDraft>>;
  readonly reload: () => void;
}) {
  const gt = useGT();
  const { draft, issue, workItem } = initial;
  const context = draftReviewContext(initial);
  const hasContext = !!(
    context.summary ||
    context.events.length ||
    context.source ||
    draft.threadId
  );
  const now = Date.parse(`${useNowMinute()}Z`);
  let reason: string | undefined;
  if (draft.status === "sending") reason = gt`Delivery is unconfirmed.`;
  else if (draft.status === "sent") reason = gt`Email sent`;
  else if (draft.status !== "draft") reason = gt`This initial draft is no longer active.`;
  else if (initial.writesEnabled === false || !draft.canEdit)
    reason = gt`This initial draft is read only.`;
  else if (issue?.archivedAt || isClosedState(issue?.state.type) || workItem?.state === "closed")
    reason = gt`Reopen the issue to edit this draft in Gmail.`;
  else if (
    workItem?.view === "waiting" ||
    (issue?.checkpointAt && Date.parse(issue.checkpointAt) > now)
  )
    reason = gt`Resume this task to edit the draft in Gmail.`;

  return (
    <div
      className={
        hasContext
          ? "grid items-start gap-5 @3xl/crm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @3xl/crm:gap-8"
          : undefined
      }
    >
      {hasContext && <CrmDraftContext context={context} threadId={draft.threadId} />}
      {reason ? (
        <InitialDraft draft={draft} reason={reason} reload={reload} />
      ) : (
        <WorkingDraft draft={draft} reload={reload} />
      )}
    </div>
  );
}

function WorkingDraft({
  draft,
  reload,
}: {
  readonly draft: CrmDraft;
  readonly reload: () => void;
}) {
  const gt = useGT();
  const [view, setView] = useState<"open" | "collapsed" | "sent">("open");
  const connections = useConnections();
  const account = useMailAccount();
  const gmail = useTitlecatQuery(
    `crm-gmail-draft:${draft.id}`,
    async (signal) => {
      const link = await openCrmGmailDraft(draft.id, signal);
      if (link.state !== "open") return link.state;
      const loaded = await loadGmailDraft(link.draftId, link.account, signal);
      if (!loaded)
        throw new Error(gt`The Gmail draft was removed. Open it again to copy the initial draft.`);
      return loaded;
    },
    view === "open",
  );
  if (view === "sent" || (gmail.status === "ready" && gmail.data === "sent"))
    return (
      <p className="rounded-lg border px-4 py-3 text-sm" role="status">
        <T>Email sent</T>
      </p>
    );
  if (view === "collapsed")
    return (
      <MailComposer
        title={gt`Gmail draft`}
        placement="inline"
        header={
          <Button variant="ghost" size="sm" aria-expanded={false} onClick={() => setView("open")}>
            <T>Expand draft</T>
          </Button>
        }
      >
        {null}
      </MailComposer>
    );
  return (
    <>
      <TitlecatQueryView state={gmail}>
        {(loaded) =>
          loaded === "read_only" ? (
            <InitialDraft
              draft={draft}
              reason={gt`This initial draft is read only.`}
              reload={reload}
            />
          ) : loaded === "sent" ? null : loaded.profile.email !== account ||
            loaded.profile.signal.aborted ? (
            <p role="status" className="p-3 text-sm">
              <T>Your Gmail account changed. Refresh to open the draft.</T>
            </p>
          ) : (
            <GmailDraftComposer
              key={loaded.request.key}
              request={{ ...loaded.request, autoOpenedInline: true }}
              preferGmail
              collapsible
              onClose={() => setView("collapsed")}
              onSaved={(saved) => invalidateMailSync(saved.message.threadId)}
              onSent={() => {
                setView("sent");
                invalidateMailSync(loaded.threadId);
                reloadCrmLists();
                reloadHomeAttention();
              }}
            />
          )
        }
      </TitlecatQueryView>
      {gmail.status === "error" &&
        connections.status === "ready" &&
        !connections.data.google.connected && (
          <div className="flex justify-center">
            <Button size="sm" onClick={() => void connectAccount("google", gmail.reload)}>
              <T>Connect Gmail</T>
            </Button>
          </div>
        )}
    </>
  );
}

function InitialDraft({
  draft,
  reason,
  reload,
}: {
  readonly draft: CrmDraft;
  readonly reason: string;
  readonly reload: () => void;
}) {
  const gt = useGT();
  const [checking, setChecking] = useState(false);
  const attempt = draft.status === "sending" ? draft.sendAttempt : null;
  const checkDelivery = () => {
    if (!attempt) return;
    setChecking(true);
    void reconcileDraftSend({
      draftId: draft.id,
      companyId: draft.companyId ?? "",
      revision: attempt.draftRevision,
      requestId: attempt.id,
      personEmail: draft.sender.email,
      fromEmail: attempt.from,
    })
      .then((result) => {
        if (result.state === "sent") {
          reloadCrmLists();
          reloadHomeAttention();
          reload();
        } else {
          toastManager.add({ type: "info", title: result.message });
        }
      })
      .catch(() => {
        toastManager.add({ type: "error", title: gt`Couldn’t check delivery` });
      })
      .finally(() => setChecking(false));
  };

  return (
    <MailComposer
      title={gt`Initial draft`}
      placement="inline"
      header={
        <div className="min-w-0">
          <h2 className="font-semibold text-sm">
            <T>Initial draft</T>
          </h2>
          <p className="text-muted-foreground text-xs">{draft.sendAttempt?.message ?? reason}</p>
        </div>
      }
      editor={{
        id: draft.id,
        fields: {
          to: draft.to,
          cc: draft.cc,
          bcc: draft.bcc,
          subject: draft.subject ?? "",
          text: draft.bodyText ?? "",
          attachments: [],
        },
        readOnly: true,
        recipientsReadOnly: true,
        onChange: () => undefined,
        preview: <CrmDraftPreview draft={draft} />,
        files: draft.attachments.map(({ id, name }) => ({
          key: id,
          name,
          disabled: false,
          onOpen: () => void downloadDraftAttachment(draft.id, id),
        })),
        ...(attempt
          ? {
              renderFooter: () => (
                <Button size="sm" disabled={checking} onClick={() => void checkDelivery()}>
                  <T>Check delivery</T>
                </Button>
              ),
            }
          : {}),
      }}
    />
  );
}

async function downloadDraftAttachment(draftId: string, fileId: string) {
  const controller = new AbortController();
  const unsubscribe = onTitlecatSessionReset(() => controller.abort());
  let tab: Window | null = null;
  try {
    const shell = window.desktopBridge;
    if (!shell) {
      tab = window.open("about:blank", "_blank");
      if (!tab) throw new Error("Allow pop-ups to download this file.");
      tab.opener = null;
    }
    const url = await draftAttachmentUrl(draftId, fileId, controller.signal);
    controller.signal.throwIfAborted();
    if (shell) await shell.openExternal(url);
    else tab?.location.replace(url);
  } catch {
    tab?.close();
    if (!controller.signal.aborted) {
      toastManager.add({
        type: "error",
        title: "Couldn’t download the attachment",
        description: "Check file access and allow pop-ups, then try again.",
      });
    }
  } finally {
    unsubscribe();
  }
}
