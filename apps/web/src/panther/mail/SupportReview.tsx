import { SendIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { DialogFooter, DialogPanel } from "../../components/ui/dialog";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { formatMailDate } from "./compose";
import { prepareMailHtml } from "./mailHtml";
import { MailHtmlFrame } from "./MailHtmlFrame";
import { SharedMailError } from "./MailStates";
import { fetchSharedBody, fetchSharedThread, type SupportDraft } from "./sharedMailApi";
import { SharedBodyContent } from "./SharedMailReader";

const NO_IMAGES: ReadonlyMap<string, string> = new Map();

export function SupportPreview({ draft }: { readonly draft: SupportDraft }) {
  const addresses = [
    ["To", draft.to],
    ["Cc", draft.cc],
    ["Bcc", draft.bcc],
    ["Subject", draft.subject],
    ["Attachments", draft.files.join(", ")],
  ] as const;
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {addresses.map(([key, value]) =>
          value ? (
            <div className="contents" key={key}>
              <dt className="text-muted-foreground">{key}</dt>
              <dd className="wrap-anywhere">{value}</dd>
            </div>
          ) : null,
        )}
      </dl>
      <div className="border-t pt-3">
        {draft.html ? (
          <MailHtmlFrame
            prepared={prepareMailHtml(draft.html, {
              showRemoteImages: false,
              inlineImages: NO_IMAGES,
            })}
          />
        ) : (
          <p className="whitespace-pre-wrap text-sm wrap-anywhere">{draft.body}</p>
        )}
      </div>
    </div>
  );
}

export function SupportReview({
  sender,
  draft,
  busy,
  onEdit,
  onSend,
}: {
  readonly sender: string;
  readonly draft: SupportDraft;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onSend: (acknowledgedMessage: string | null) => void;
}) {
  const [reviewed, setReviewed] = useState(false);
  const context = useTitlecatQuery(
    `support-review:${draft.id}:${draft.revision}`,
    async (signal) => {
      if (!draft.thread_id) return null;
      const thread = await fetchSharedThread(sender, draft.thread_id, signal);
      const latest = thread.messages.at(-1);
      if (!latest) throw new Error("Open the conversation again before sending.");
      const body = await fetchSharedBody(sender, latest.id, signal);
      return { latest, body };
    },
  );
  const conversation = context.status === "ready" ? context.data : null;
  const needsReview = conversation !== null && conversation.latest.id !== draft.reply_to;
  const canSend = !busy && context.status === "ready" && (!needsReview || reviewed);

  return (
    <>
      <DialogPanel>
        {context.status === "error" ? (
          <SharedMailError message={context.message} onRetry={context.reload} />
        ) : context.status === "loading" && draft.thread_id ? (
          <p role="status" className="text-muted-foreground text-sm">
            Checking the conversation…
          </p>
        ) : conversation ? (
          <div className="space-y-2 rounded-lg border p-3">
            <p className="font-medium text-sm wrap-anywhere">
              Latest message from {conversation.latest.from || "unknown sender"}
            </p>
            <p className="text-muted-foreground text-xs">
              {formatMailDate(new Date(conversation.latest.date))}
            </p>
            <div className="max-h-44 space-y-2 overflow-y-auto">
              <SharedBodyContent content={conversation.body} />
            </div>
            {needsReview ? (
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={reviewed} disabled={busy} onCheckedChange={setReviewed} />
                I reviewed the newer message in this conversation.
              </label>
            ) : null}
          </div>
        ) : null}
        <SupportPreview draft={draft} />
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onEdit}>
          Back to editing
        </Button>
        <Button
          disabled={!canSend}
          onClick={() => {
            if (canSend) onSend(conversation?.latest.id ?? null);
          }}
        >
          <SendIcon />
          {busy ? "Sending…" : "Send from Support"}
        </Button>
      </DialogFooter>
    </>
  );
}
