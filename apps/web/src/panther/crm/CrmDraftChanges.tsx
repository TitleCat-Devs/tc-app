import { Button } from "../../components/ui/button";
import { LinkedText } from "../mail/MailMessageView";
import { PantherLink } from "../panel/pantherRouter";
import { TitlecatQueryView } from "../PantherPage";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { getActivity, getThread } from "./crmApi";
import { addressText } from "./crmModel";

async function changedMessages(
  ids: readonly string[],
  threadId: string | null | undefined,
  signal: AbortSignal,
) {
  // A thread page includes full text but collapses duplicate copies of a message.
  const thread = threadId && ids.length > 1 ? await getThread(threadId, signal) : null;
  const byId = new Map(thread?.messages.map((activity) => [activity.id, activity]));
  const messages = await Promise.all(ids.map((id) => byId.get(id) ?? getActivity(id, signal)));
  return messages.every(
    (activity, index) =>
      activity.id === ids[index] &&
      activity.kind === "email" &&
      ["staff", "support", "private"].includes(activity.visibility) &&
      activity.data.text?.trim(),
  )
    ? messages
    : null;
}

export function CrmDraftChanges({
  ids,
  disabled,
  threadId,
  reviewed,
  onReviewed,
}: {
  readonly ids: readonly string[];
  readonly disabled: boolean;
  readonly threadId: string | null | undefined;
  readonly reviewed: boolean;
  readonly onReviewed: () => void;
}) {
  const messages = useTitlecatQuery(`draft-changes:${threadId}:${ids.join(",")}`, (signal) =>
    changedMessages(ids, threadId, signal),
  );
  return (
    <section
      aria-label="New mail"
      className="flex flex-col gap-3 rounded-md border-s-2 border-primary bg-accent/50 p-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">New mail since this draft was written</h3>
        {threadId ? (
          <Button
            size="sm"
            variant="outline"
            render={<PantherLink to="/crm/threads/$threadId" params={{ threadId }} />}
          >
            Open conversation
          </Button>
        ) : null}
      </div>
      <TitlecatQueryView state={messages}>
        {(items) =>
          items ? (
            <>
              <ol className="max-h-80 divide-y overflow-auto">
                {items.map((message) => (
                  <li key={message.id} className="flex flex-col gap-2 py-2 wrap-anywhere">
                    <div className="flex flex-wrap justify-between gap-x-3 text-xs">
                      <span className="font-medium">
                        {addressText(message.data.from) ?? "Unknown sender"}
                      </span>
                      <time className="text-muted-foreground" dateTime={message.occurredAt}>
                        {new Date(message.occurredAt).toLocaleString()}
                      </time>
                    </div>
                    <p className="whitespace-pre-wrap">
                      <LinkedText text={message.data.text ?? ""} />
                    </p>
                    {message.data.attachments?.map((file) => (
                      <span key={file.id} className="text-muted-foreground text-xs">
                        {file.name}
                      </span>
                    ))}
                  </li>
                ))}
              </ol>
              <div>
                <Button
                  size="sm"
                  variant="outline"
                  aria-pressed={reviewed}
                  disabled={disabled}
                  onClick={onReviewed}
                >
                  {reviewed ? "Reviewed · Undo" : "I’ve reviewed the new mail"}
                </Button>
              </div>
            </>
          ) : (
            <p>
              Some messages are hidden or unavailable. Ask someone who can review the conversation
              to send this draft.
            </p>
          )
        }
      </TitlecatQueryView>
    </section>
  );
}
