import { MessageSquarePlusIcon, PenLineIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { NEW_THREAD_HINT } from "../keybindingLabels";
import { ItemPresence } from "../links/ItemPresence";
import type { ItemRef } from "../links/itemRef";
import type { WorkObject } from "../objects/workObject";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { isMailContextError, MAIL_DRAFT_PROMPT } from "./agentPrompt";
import { rememberDraftRequest, useAgentReply } from "./AgentReply";
import { mailboxSignal } from "./mailSync";

export function MailAgentActions({
  links,
  load,
  personal = false,
  single = false,
  staffOnly = false,
  reply,
}: {
  readonly links: readonly ItemRef[];
  readonly load: (signal: AbortSignal, onProgress: (loaded: number) => void) => Promise<WorkObject>;
  readonly personal?: boolean;
  readonly single?: boolean;
  readonly staffOnly?: boolean;
  readonly reply?:
    | {
        readonly source: string;
        readonly open: () => void;
        readonly check?: (signal: AbortSignal) => Promise<void>;
      }
    | undefined;
}) {
  const panel = usePantherPanelHost();
  const suggestion = useAgentReply(reply?.source);
  const addToThread = useAddItemsToThread();
  const pending = useRef<{ controller: AbortController; opening: boolean } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const active = panel?.active !== false;
  const conversation = links.find((link) => link.kind === "email" || link.kind === "shared-mail");
  const label = single
    ? "Add this email to thread"
    : staffOnly
      ? "Add whole conversation to thread"
      : "Add conversation to thread";
  const description = single
    ? "Add this message, including any quoted text."
    : staffOnly
      ? "Add staff email from every page. Excludes private, Support and metadata-only messages."
      : "Add all messages you can see, including earlier replies.";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop paged reads when the source or active employee changes
  useEffect(() => {
    if (!active) return;
    const cancel = () => pending.current?.controller.abort();
    const unsubscribe = onTitlecatSessionReset(cancel);
    return () => {
      unsubscribe();
      // Full-page mail unmounts while openDraft navigates to the new thread.
      if (!pending.current?.opening) cancel();
    };
  }, [active]);

  const attach = async (draft: boolean, newThread = false) => {
    const login = titlecatSessionId();
    if (!active || !login || pending.current) return;
    const controller = new AbortController();
    const action = { controller, opening: false };
    pending.current = action;
    const account = personal ? mailboxSignal() : undefined;
    const signal = account ? AbortSignal.any([controller.signal, account]) : controller.signal;
    const isCurrent = () => titlecatSessionId() === login && !signal.aborted;
    setError("");
    setProgress(0);
    try {
      const object = await load(signal, setProgress);
      if (draft && reply?.check && isCurrent()) await reply.check(signal);
      if (isCurrent()) {
        action.opening = true;
        const thread = await addToThread({
          objects: [object],
          links,
          prompt: draft ? MAIL_DRAFT_PROMPT : undefined,
          singleSource: draft,
          newThread,
          isCurrent,
        });
        if (draft && thread && reply && isCurrent()) {
          rememberDraftRequest(thread, reply.source, object, login, account);
        }
      }
    } catch (reason) {
      if (isCurrent()) {
        setError(
          isMailContextError(reason)
            ? reason.message
            : "Couldn’t load the full message history. Refresh mail and try again.",
        );
      }
      controller.abort();
    }
    pending.current = null;
    setProgress(null);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {active && !single && conversation && <ItemPresence itemId={conversation.id} compact />}
      {progress !== null ? (
        <>
          <span
            role="status"
            className="inline-flex items-center gap-1.5 text-muted-foreground text-xs"
          >
            <Spinner size="sm" tone="muted" />
            {progress
              ? `Loaded ${progress} ${progress === 1 ? "message" : "messages"}…`
              : "Preparing mail…"}
          </span>
          <Button size="xs" variant="ghost" onClick={() => pending.current?.controller.abort()}>
            Cancel
          </Button>
        </>
      ) : (
        <>
          <Button
            size="xs"
            variant={single ? "ghost-muted" : "outline"}
            aria-label={label}
            onClick={(event) => void attach(false, event.shiftKey)}
            title={`${description} Attachments are listed by name. ${NEW_THREAD_HINT}`}
          >
            <MessageSquarePlusIcon />
            {single || staffOnly ? (
              label
            ) : (
              <span>
                Add conversation<span className="hidden @lg/reader:inline"> to thread</span>
              </span>
            )}
          </Button>
          {staffOnly && <span className="text-muted-foreground text-xs">Staff messages only</span>}
          {reply &&
            (suggestion ? (
              <Button size="xs" variant="outline" onClick={reply.open}>
                <PenLineIcon />
                Review agent reply
              </Button>
            ) : (
              <Button
                size="xs"
                variant="outline"
                aria-label="Draft with my agent"
                onClick={() => void attach(true)}
                title="Review a prompt with the full conversation. Panther opens a separate draft if the current thread already has context."
              >
                <PenLineIcon />
                <span>
                  Draft with <span className="hidden @lg/reader:inline">my </span>agent
                </span>
              </Button>
            ))}
        </>
      )}
      {error && (
        <span role="alert" className="text-destructive text-xs">
          {error}
        </span>
      )}
    </div>
  );
}
