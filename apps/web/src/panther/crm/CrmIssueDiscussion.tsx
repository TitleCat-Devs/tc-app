import { useState } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { Button } from "../../components/ui/button";
import { Kbd } from "../../components/ui/kbd";
import { Spinner } from "../../components/ui/spinner";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { randomUUID } from "../../lib/utils";
import { HomeSection } from "../home/HomeSection";
import { TitlecatQueryView } from "../PantherPage";
import { MessageRecordLinks } from "../records/MessageRecordLinks";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { addIssueComment, getIssueDetail, listIssueComments, type CrmIssueEvent } from "./crmApi";

import { CRM_REASON, CrmEmpty, formatDay, SUBMIT_SHORTCUT } from "./CrmParts";
import { errorMessage } from "../errorMessage";

const timeFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function formatTime(value: string | null) {
  return value ? timeFormat.format(new Date(value)) : null;
}

type CommentPosted = (previousVersion: number | undefined, nextVersion: number | undefined) => void;

interface CommentEditorProps {
  readonly issueId: string;
  readonly onPosted: CommentPosted;
  readonly saving: boolean;
  readonly setSaving: (value: boolean) => void;
}

export function IssueComments({ issueId, onPosted, saving, setSaving }: CommentEditorProps) {
  const [history, setHistory] = useState<string[]>([]);
  const after = history.at(-1);
  const comments = useTitlecatQuery(`crm-issue-comments:${issueId}:${after ?? ""}`, (signal) =>
    listIssueComments(issueId, signal, after),
  );
  return (
    <HomeSection title="Comments">
      <TitlecatQueryView state={comments} reason={CRM_REASON}>
        {(page) => (
          <div className="flex flex-col gap-3">
            {page.pageInfo.hasNextPage || after ? (
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!page.pageInfo.hasNextPage || !page.pageInfo.endCursor}
                  onClick={() => {
                    const cursor = page.pageInfo.endCursor;
                    if (cursor) setHistory([...history, cursor]);
                  }}
                >
                  Older comments
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!after}
                  onClick={() => setHistory(history.slice(0, -1))}
                >
                  Newer comments
                </Button>
              </div>
            ) : null}
            {page.nodes.length === 0 ? (
              <p className="text-muted-foreground text-sm">No comments yet.</p>
            ) : (
              <ol className="divide-y divide-border/70 border-t border-border/70">
                {/* The CRM lists a staff member's comments newest first. */}
                {page.nodes.toReversed().map((comment) => (
                  <li key={comment.id} className="flex min-w-0 flex-col gap-2 py-3">
                    <p className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 wrap-anywhere text-muted-foreground text-xs tabular-nums">
                      <span className="font-medium text-foreground text-sm">
                        {comment.user?.name ?? "Someone"}
                      </span>{" "}
                      {formatTime(comment.createdAt)}
                    </p>
                    <MessageRecordLinks source="comment" text={comment.body} />
                    <ChatMarkdown text={comment.body} cwd={undefined} parseRawHtml={false} />
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </TitlecatQueryView>
      {comments.status === "error" ? (
        <div>
          <Button size="sm" variant="outline" onClick={comments.reload}>
            Retry
          </Button>
        </div>
      ) : null}
      <CommentComposer
        issueId={issueId}
        visible={comments.status === "ready" && comments.data.canComment !== false}
        saving={saving}
        setSaving={setSaving}
        onPosted={(previous, next) => {
          onPosted(previous, next);
          if (after) setHistory([]);
          else comments.reload();
        }}
      />
    </HomeSection>
  );
}

function CommentComposer({
  issueId,
  onPosted,
  saving,
  setSaving,
  visible,
}: CommentEditorProps & { readonly visible: boolean }) {
  const [body, setBody] = useState("");
  // Kept across a failed post so retrying can't add the comment twice.
  const [commentId, setCommentId] = useState(() => randomUUID());
  const [posting, setPosting] = useState(false);

  const post = async () => {
    const text = body.trim();
    if (text.length === 0 || saving) return;
    const epoch = titlecatSessionEpoch();
    setSaving(true);
    setPosting(true);
    const result = await addIssueComment(issueId, commentId, text).then(
      (response) => ({ response }),
      (error: unknown) => ({ error }),
    );
    if (epoch !== titlecatSessionEpoch()) return;
    setPosting(false);
    setSaving(false);
    if ("error" in result) {
      toastManager.add({
        type: "error",
        title: "Couldn’t post the comment",
        description: errorMessage(result.error),
      });
      return;
    }
    setBody("");
    setCommentId(randomUUID());
    onPosted(result.response.previousIssueVersion, result.response.issueVersion);
  };

  if (!visible) return null;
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
        placeholder="Comment on this issue…"
        maxLength={65536}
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
      <div className="flex flex-wrap items-center gap-2">
        <span className="me-auto text-muted-foreground text-xs">
          Visible to everyone with access to this issue.
        </span>
        <span className="hidden text-muted-foreground text-xs @lg/crm:inline">
          <Kbd>{SUBMIT_SHORTCUT}</Kbd>
        </span>
        <Button type="submit" size="sm" disabled={saving || body.trim().length === 0}>
          {posting ? <Spinner size="sm" /> : null}
          Post comment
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

export function IssueActivity({ issueId }: { readonly issueId: string }) {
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
                  <span className="min-w-0 flex-1 wrap-anywhere text-muted-foreground">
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
