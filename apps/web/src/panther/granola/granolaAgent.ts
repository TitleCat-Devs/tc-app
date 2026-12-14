import {
  granolaReferenceId,
  type GranolaAgentRead,
  type GranolaAgentResult,
} from "@t3tools/contracts";
import { useEffect } from "react";

import { randomUUID } from "../../lib/utils";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { onAccountChange } from "../connections/accountChanges";
import { readAutomaticAgentAccess } from "../connections/agentSetupIntent";
import { workspaceAgentGrant } from "../connections/titlecatMcp";
import { hasPantherReceipt, recoverPantherReceipts } from "../panel/pantherSendReceipts";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { captureGranolaConnection, readNote, readTranscript } from "./granola";

type Position = {
  readonly source: string;
  readonly apiCursor?: string | undefined;
  readonly offset: number;
  readonly page?: { text: string; next: string | null };
};
type Pending = Position & { expires: number; timer: ReturnType<typeof setTimeout> };

// One single-use cursor holds the remainder of one provider page, never a meeting history.
const positions = new Map<string, Pending>();
const lifetime = 60_000;
function forget(id: string) {
  clearTimeout(positions.get(id)?.timer);
  positions.delete(id);
}
function clearPages() {
  for (const id of positions.keys()) forget(id);
}
onTitlecatSessionReset(clearPages);
onAccountChange((source) => {
  if (source === "granola") clearPages();
});

function remember(position: Position) {
  const id = randomUUID();
  positions.set(id, {
    ...position,
    expires: performance.now() + lifetime,
    timer: setTimeout(() => forget(id), lifetime),
  });
  if (positions.size > 16) forget(positions.keys().next().value!);
  return id;
}

function page(text: string, next: string | null, position: Position): GranolaAgentResult {
  if (position.offset > text.length || next === position.apiCursor) return { error: "expired" };
  // Deferred MCP clients can clip large results. Split at a line boundary where possible.
  const remaining = text.slice(position.offset);
  const { read } = new TextEncoder().encodeInto(remaining, new Uint8Array(6_000));
  const line = remaining.lastIndexOf("\n", read - 1);
  const end = read < remaining.length && line > read / 2 ? line + 1 : read;
  const nextCursor =
    end < remaining.length
      ? remember({
          source: position.source,
          apiCursor: position.apiCursor,
          offset: position.offset + end,
          page: { text, next },
        })
      : next
        ? remember({ source: position.source, apiCursor: next, offset: 0 })
        : null;
  return { text: remaining.slice(0, end), nextCursor };
}

export async function readAttachedMeeting(request: GranolaAgentRead): Promise<GranolaAgentResult> {
  const { record, input, environmentId, threadId } = request;
  const { noteId, part, cursor } = input;
  const current = captureGranolaConnection();
  const authorized = () =>
    current() &&
    readAutomaticAgentAccess() &&
    readPrimaryEnvironmentId() === environmentId &&
    hasPantherReceipt(request, record);
  if (granolaReferenceId(record) !== noteId) return { error: "reattach" };
  if (
    !cursor &&
    current() &&
    readAutomaticAgentAccess() &&
    environmentId === readPrimaryEnvironmentId() &&
    !hasPantherReceipt(request, record)
  )
    await recoverPantherReceipts(request, [record]);
  if (!authorized()) {
    if (cursor) forget(cursor);
    return { error: "reattach" };
  }
  const source = JSON.stringify([environmentId, threadId, record.contextId, noteId, part]);
  const pending = cursor ? positions.get(cursor) : undefined;
  if (cursor && pending?.source !== source) return { error: "expired" };
  const position: Position = pending ?? { source, offset: 0 };
  try {
    if (!(await workspaceAgentGrant()) || !authorized()) {
      clearPages();
      return { error: "reconnect" };
    }
    if (cursor && pending) {
      if (positions.get(cursor) !== pending) return { error: "expired" };
      forget(cursor);
      if (performance.now() >= pending.expires) return { error: "expired" };
      if (pending.page) return page(pending.page.text, pending.page.next, position);
    }
    if (part === "summary") {
      const note = await readNote(noteId);
      if (!authorized() || note.id !== noteId) return { error: "reattach" };
      return page(note.summary, null, position);
    }
    const transcript = await readTranscript(noteId, undefined, position.apiCursor);
    if (!authorized()) return { error: "reattach" };
    const text = transcript.items
      .map(({ start, speaker, text }) => `${start ? `[${start}] ` : ""}${speaker}: ${text}\n`)
      .join("");
    return page(text, transcript.cursor, position);
  } catch (error) {
    if (error instanceof Error && error.cause === "expired") return { error: "expired" };
    if (
      error instanceof Error &&
      ["session", "key", "denied", "disconnected"].includes(String(error.cause))
    ) {
      clearPages();
      return { error: "reconnect" };
    }
    return { error: "unavailable" };
  }
}

export function useGranolaAgentReads() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- An agent may request a sent reference after the Granola tab closes.
  useEffect(() => window.desktopBridge?.onGranolaAgentRead?.(readAttachedMeeting), []);
}
