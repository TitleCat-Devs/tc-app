import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { ThreadHistoryMeta } from "@t3tools/client-runtime/state/threads";
import type {
  ChatAttachment,
  ComposerContextRecord,
  OrchestrationMessageContext,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { readWorkObject, WORK_OBJECT_KIND } from "../objects/workObject";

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

export function containsLikelySecret(text: string) {
  return (
    CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text)) ||
    (CARD_NUMBER.test(text) && CARD_NUMBER.test(text.replace(RECORD_UUID, " ")))
  );
}

interface Message {
  // Quiet thread projections keep assistant text on the message, not the turn item.
  readonly text?: string | undefined;
  readonly context?: OrchestrationMessageContext | undefined;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
}

const messagePrivacy = new WeakMap<Message, boolean>();

// Panther inserts an archive-only marker into source payloads. The employee's own
// message controls team visibility. A private handover is deliberately separate.
export function privateRecord(record: ComposerContextRecord) {
  if (record.kind !== WORK_OBJECT_KIND) return isPrivateMarker(JSON.stringify(record));
  if (!("payload" in record)) return true;
  const item = readWorkObject(record.payload);
  return Option.isNone(item) || item.value.kind === "team-session" || isPrivateMarker(record.label);
}

export function isPrivateMessage(message: Message) {
  const cached = messagePrivacy.get(message);
  if (cached !== undefined) return cached;
  const marked =
    isPrivateMarker(message.text ?? "") ||
    (message.context?.guest !== undefined &&
      isPrivateMarker(JSON.stringify(message.context.guest))) ||
    message.context?.records.some(privateRecord) === true ||
    message.attachments?.some((attachment) => isPrivateMarker(JSON.stringify(attachment))) === true;
  messagePrivacy.set(message, marked);
  return marked;
}

export function isPrivateProjection(
  projection: Pick<ThreadStructure, "messages" | "visibleTurnItems">,
) {
  return (
    projection.messages.some((message) => message.role !== "system" && isPrivateMessage(message)) ||
    projection.visibleTurnItems.some(
      ({ item }) =>
        (item.type === "user_message" || item.type === "assistant_message") &&
        isPrivateMessage(item),
    )
  );
}

// A new [private] prompt can reach the shell before its context reaches the detail stream.
export function hasShareablePrompt(
  projection: Pick<ThreadStructure, "messages" | "visibleTurnItems" | "thread">,
  latestUserMessageAt: string | null,
) {
  const { thread } = projection;
  return (
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    !isPrivateMarker(thread.title) &&
    !isPrivateProjection(projection) &&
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
