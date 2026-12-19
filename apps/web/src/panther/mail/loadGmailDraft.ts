import { getDraft } from "./gmailApi";
import { currentMailbox, loadThreadBody } from "./mailSync";
import { parseMessage } from "./mime";
import { draftRequest } from "./personalDraft";

export async function loadGmailDraft(draftId: string, mailbox: string, signal: AbortSignal) {
  const profile = await currentMailbox("interactive");
  if (profile.email.toLowerCase() !== mailbox.toLowerCase())
    throw new Error("Open this draft in its original Gmail account.");
  const requestSignal = AbortSignal.any([signal, profile.signal]);
  requestSignal.throwIfAborted();
  const saved = await getDraft(draftId, "full", requestSignal);
  if (!saved) return null;
  const parsed = parseMessage(saved.message);
  const thread = parsed.inReplyTo
    ? await loadThreadBody(profile.email, saved.message.threadId, requestSignal).catch(
        () => undefined,
      )
    : undefined;
  requestSignal.throwIfAborted();
  const request = draftRequest(parsed, thread?.messages?.map(parseMessage) ?? [], profile.email);
  return {
    profile,
    threadId: saved.message.threadId,
    request: {
      ...request,
      gmailDraftId: saved.id,
      placement: "inline" as const,
    },
  };
}
