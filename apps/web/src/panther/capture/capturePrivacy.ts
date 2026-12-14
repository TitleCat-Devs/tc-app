import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { ThreadHistoryMeta } from "@t3tools/client-runtime/state/threads";
import * as DateTime from "effect/DateTime";

// Legacy archives and separately reviewed notes still use this marker.
export function isPrivateMarker(text: string) {
  return /\[private\]/i.test(text);
}

// Catch deterministic archive redactions before text leaves this device.
const CREDENTIAL_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  /\bgrn_[a-z\d._~+/-]{8,}/i,
  /\b(?:sk-[a-z\d_-]{16,}|(?:AKIA|ASIA)[A-Z\d]{16}|gh[pousr]_[a-z\d]{20,}|github_pat_[a-z\d_]{20,}|xox[baprs]-[a-z\d-]{10,}|AIza[a-z\d_-]{30,})/i,
  /(?:password|passwd|api[ _-]?key|secret(?:[ _-]?(?:access[ _-]?)?key)?|token|authorization|cookie)["']?\s*[=:]/i,
  /\bbearer\s+\S+|\b[a-z][a-z\d+.-]{1,20}:\/\/[^\s:/]+:[^\s@]+@/i,
  /\b(?:Basic\s+[A-Za-z\d+/]{20,}={0,2}|eyJ[\w-]+\.[\w-]+\.[\w-]+|ya29\.[\w.-]{10,})/,
  /--(?:password|passwd|api[-_]key|token|secret)\s+\S+|\b(?:password|api[ _-]?key|access token) is\s+\S+/i,
  /\b\d{3}-\d{2}-\d{4}\b/,
  /[a-z\d+/_=-]{100,}|data:[\w.+/-]+;base64,|\p{Bidi_Control}/iu,
];

// A numeric section of a record UUID can look like a card number. Keep all other checks on the full text.
const RECORD_UUID =
  /(?:\/crm\/(?:people|issues|companies|threads)\/|[?&](?:issue|company|person|thread)=)[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\b/gi;
const CARD_NUMBER = /\b(?:\d[ -]?){13,19}\b/;

// Check credentials against the unchanged text. Only a labelled record identifier is
// exempt from the numeric check, and only in fields that accept record numbers.
const RECORD_NUMBER =
  /\b(?:deed|instrument|reception|recording|invoice|file|order|document|commitment)(?:\s+(?:no\.?|number|id))?[\t #:-]*\d{13,19}\b/gi;

export function containsLikelySecret(text: string, context?: "records") {
  const numericText = context === "records" ? text.replace(RECORD_NUMBER, " ") : text;
  return (
    CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text)) ||
    (CARD_NUMBER.test(numericText) && CARD_NUMBER.test(numericText.replace(RECORD_UUID, " ")))
  );
}

// The shell can advance before the detail stream used by the checkpoint editor.
export function hasShareablePrompt(
  projection: Pick<ThreadStructure, "messages" | "thread">,
  latestUserMessageAt: string | null,
) {
  const { thread } = projection;
  return (
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    latestUserMessageAt !== null &&
    projection.messages.some(
      (message) =>
        message.role === "user" && DateTime.formatIso(message.updatedAt) === latestUserMessageAt,
    )
  );
}

export function hasCompleteHistory(history: ThreadHistoryMeta) {
  return (
    !history.loading &&
    history.error === null &&
    !history.hasMoreHistory &&
    history.historyCursor === null &&
    !history.gaps?.length
  );
}
