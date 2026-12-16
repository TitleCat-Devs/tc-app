import { getMailHistory } from "./gmailApi";
import { applyLabelChange, newerRevision, type ThreadSummary } from "./mailModel";
import { recordHistoryPage } from "./mailUsage";
import { titlecatProviderStatus, titlecatRateLimited } from "../titlecat/titlecatAdmin";

interface Candidate {
  readonly row: ThreadSummary;
  readonly revision: string;
}

type ThreadId = { readonly id: string; readonly historyId?: string };

/**
 * For a burst, replay label changes against the exact messages in the previous list.
 * New mail, missing history and ambiguous membership always take the normal metadata path.
 */
export async function changedLabels(
  start: string | undefined,
  listing: readonly ThreadId[],
  known: ReadonlyMap<string, ThreadSummary>,
  signal: AbortSignal,
  priority?: "background" | "interactive",
) {
  const resolved = new Map<string, ThreadSummary>();
  if (!start) return resolved;
  const candidates = new Map<string, Candidate>();
  for (const { id, historyId } of listing) {
    const row = known.get(id);
    if (
      !row?.historyId ||
      !historyId ||
      !newerRevision(historyId, row.historyId) ||
      !newerRevision(historyId, start) ||
      row.labelIds.includes("DRAFT") ||
      (row.messageCount !== 1 && !row.messageLabels)
    )
      continue;
    candidates.set(id, { row, revision: historyId });
  }
  if (candidates.size < 2) return resolved;

  let pageToken: string | undefined;
  const tokens = new Set<string>();
  // Bound serial catch-up so long-idle devices fall back to metadata fetches instead of stalling.
  const maxPages = Math.min(5, Math.max(1, Math.ceil(candidates.size / 3)));
  for (let page = 0; page < maxPages && candidates.size; page++) {
    recordHistoryPage();
    const result = await getMailHistory(start, pageToken, signal, priority).catch(
      (error: unknown) => {
        signal.throwIfAborted();
        const status = titlecatProviderStatus(error);
        if (titlecatRateLimited(error) || status === 401 || status === 403) throw error;
        return undefined;
      },
    );
    if (!result) break;
    for (const event of result.history ?? []) {
      for (const { message } of [
        ...(event.messagesAdded ?? []),
        ...(event.messagesDeleted ?? []),
      ]) {
        candidates.delete(message.threadId);
      }
      const updated = new Set<string>();
      for (const action of ["labelsAdded", "labelsRemoved"] as const) {
        for (const { message, labelIds } of event[action] ?? []) {
          const id = message.threadId;
          const item = candidates.get(id);
          if (!item || !newerRevision(event.id, item.row.historyId)) continue;
          const row = item.row;
          const labels = row.messageLabels ?? [{ id: row.lastMessageId, labelIds: row.labelIds }];
          if (
            newerRevision(event.id, item.revision) ||
            !labels.some((m) => m.id === message.id) ||
            labelIds.some((label) => label === "DRAFT" || label === "TRASH" || label === "SPAM")
          ) {
            candidates.delete(id);
            continue;
          }
          const change =
            action === "labelsAdded"
              ? { add: labelIds, remove: [] }
              : { add: [], remove: labelIds };
          const next = labels.map((m) =>
            m.id === message.id ? { ...m, labelIds: applyLabelChange(m.labelIds, change) } : m,
          );
          candidates.set(id, {
            ...item,
            row: {
              ...row,
              labelIds: [...new Set(next.flatMap((m) => m.labelIds))],
              ...(row.messageLabels ? { messageLabels: next } : {}),
            },
          });
          updated.add(id);
        }
      }
      // All edits sharing a history ID are one unit. Commit only on the exact listed revision.
      for (const id of updated) {
        const item = candidates.get(id);
        if (item?.revision === event.id) {
          resolved.set(id, { ...item.row, historyId: event.id });
          candidates.delete(id);
        }
      }
    }
    pageToken = result.nextPageToken;
    if (!pageToken || tokens.has(pageToken)) break;
    tokens.add(pageToken);
  }
  return resolved;
}
