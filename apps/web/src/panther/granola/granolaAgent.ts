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
import { hasPantherReceipt } from "../panel/pantherSendReceipts";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { captureGranolaConnection, readNote, readTranscript } from "./granola";

type Position = {
  readonly source: string;
  readonly apiCursor?: string | undefined;
  readonly offset: number;
};
// Keep only positions. Reading a subsequent chunk goes back through the same employee, grant
// and Granola permission checks, even when it continues a single long utterance.
const positions = new Map<string, Position>();
onTitlecatSessionReset(() => positions.clear());
onAccountChange((source) => {
  if (source === "granola") positions.clear();
});

function remember(position: Position) {
  const id = randomUUID();
  positions.set(id, position);
  if (positions.size > 128) positions.delete(positions.keys().next().value!);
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
      ? remember({ ...position, offset: position.offset + end })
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
  if (granolaReferenceId(record) !== noteId || !authorized()) return { error: "reattach" };
  const source = JSON.stringify([environmentId, threadId, record.contextId, noteId, part]);
  const position = cursor ? positions.get(cursor) : { source, offset: 0 };
  if (position?.source !== source) return { error: "expired" };
  try {
    if (!(await workspaceAgentGrant()) || !authorized()) return { error: "reconnect" };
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
    )
      return { error: "reconnect" };
    return { error: "unavailable" };
  }
}

export function useGranolaAgentReads() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- An agent may request a sent reference after the Granola tab closes.
  useEffect(() => window.desktopBridge?.onGranolaAgentRead?.(readAttachedMeeting), []);
}
