import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { ThreadHistoryMeta } from "@t3tools/client-runtime/state/threads";
import type { ComposerContextRecord, OrchestrationMessageContext } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { isPrivateWorkItem, readWorkObject, WORK_OBJECT_KIND } from "../objects/workObject";

export function isPrivateMarker(text: string) {
  return /\[private\]/i.test(text);
}

// Catch deterministic archive redactions before the draft leaves this device.
// A human still reviews the whole checkpoint, and the server applies its own checks.
const CREDENTIAL_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  /\bgrn_[a-z\d._~+/-]{8,}/i,
  /\b(?:sk-[a-z\d_-]{16,}|(?:AKIA|ASIA)[A-Z\d]{16}|gh[pousr]_[a-z\d]{20,}|github_pat_[a-z\d_]{20,}|xox[baprs]-[a-z\d-]{10,}|AIza[a-z\d_-]{30,})/i,
  /(?:password|passwd|api[ _-]?key|secret(?:[ _-]?(?:access[ _-]?)?key)?|token|authorization|cookie)["']?\s*[=:]/i,
  /\bbearer\s+\S+|\b[a-z][a-z\d+.-]{1,20}:\/\/[^\s:/]+:[^\s@]+@/i,
  /\b(?:\d[ -]?){13,19}\b|\b\d{3}-\d{2}-\d{4}\b/,
  /[a-z\d+/_=-]{100,}|data:[\w.+/-]+;base64,|\p{Bidi_Control}/iu,
];

export function containsLikelySecret(text: string) {
  return CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text));
}

interface Prompt {
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
}

const promptPrivacy = new WeakMap<Prompt, boolean>();

function privateRecord(record: ComposerContextRecord) {
  if (isPrivateMarker(record.label)) return true;
  if (!("payload" in record)) return false;
  if (record.kind === WORK_OBJECT_KIND) {
    const item = readWorkObject(record.payload);
    if (Option.isNone(item) || isPrivateWorkItem(item.value)) return true;
  }
  return isPrivateMarker(JSON.stringify(record.payload));
}

function isPrivatePrompt(prompt: Prompt) {
  const cached = promptPrivacy.get(prompt);
  if (cached !== undefined) return cached;
  const marked =
    isPrivateMarker(prompt.text) || prompt.context?.records.some(privateRecord) === true;
  promptPrivacy.set(prompt, marked);
  return marked;
}

export function isPrivateProjection(
  projection: Pick<ThreadStructure, "messages" | "visibleTurnItems">,
) {
  return (
    projection.messages.some((message) => message.role === "user" && isPrivatePrompt(message)) ||
    projection.visibleTurnItems.some(
      ({ item }) => item.type === "user_message" && isPrivatePrompt(item),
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
