import {
  isMovedThreadId,
  type ChatAttachment,
  type ComposerContextRecord,
  type OrchestrationV2ThreadTranscript,
  type OrchestrationV2TurnItem,
  type RunId,
} from "@t3tools/contracts";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";

import { WORK_OBJECT_KIND } from "../objects/workObject";
import { containsLikelySecret, isPrivateMarker, isPrivateMessage } from "./capturePrivacy";

const MAX_BYTES = Math.floor(3.8 * 1024 * 1024);
const MAX_MESSAGES = 5_000;
const MAX_TEXT = 64_000;

interface PublicMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly timestamp: string;
  readonly truncated: boolean;
}

type PublicTranscript =
  | { readonly kind: "private" }
  | { readonly kind: "skip" }
  | {
      readonly kind: "public";
      readonly title: string;
      readonly omitted: number;
      readonly messages: ReadonlyArray<PublicMessage>;
      readonly turn?: {
        readonly prompts: ReadonlyArray<PublicMessage>;
        readonly answered: boolean;
        readonly usedIntegration: boolean;
      };
    };

type UserMessage = Extract<OrchestrationV2TurnItem, { type: "user_message" }>;

// Provider prompts can reappear verbatim in replies and older imports, without a context record.
const CONTEXT_TAG =
  /(?:<|&lt;|\\u003c)\/?(?:t3[_-][\w-]+|context\s+kind|assistant_citations|user_request|environment_context|system(?:[-_]\w+)?|developer(?:_instructions)?|instructions|user_instructions)\b/i;
const CONTEXT_TEXT =
  /\[T3 Code:|; ref=[\w-]+\]|# AGENTS\.md instructions for |Saved thread history from another environment|Provider context handoff\. Thread:|\[Historical \w+; \w+; thread=|t3-(?:citation|thread):/i;
const PROTECTED_TOOL =
  /secret|password|credential|keychain|1password|t3_thread_(?:read|import|handoff)|browser|computer_use|(?:oauth|access|refresh)[_.-]?token/i;
const PRIVATE_PATH =
  /(?:^|[/\\])(?:\.env(?:\.[^/\\]+)?|\.aws|\.ssh|\.gnupg|credentials(?:\.json)?|id_rsa|id_ed25519|[^/\\]+\.pem)(?:[/\\]|$)/i;

function sensitive(text: string) {
  return (
    isPrivateMarker(text) ||
    containsLikelySecret(text) ||
    CONTEXT_TAG.test(text) ||
    CONTEXT_TEXT.test(text) ||
    /t3-context:/i.test(text)
  );
}

function sensitivePayload(value: unknown) {
  if (value == null) return false;
  if (typeof value === "string") return sensitive(value);
  return sensitive(JSON.stringify(value));
}

// Only redact paths to attachments actually carried by the conversation. A long unrelated
// path or a guessed attachment ID must still go through the ordinary credential checks.
const ATTACHMENT_PATH =
  /(?:file:\/\/)?(?:[a-z]:)?(?:[/\\](?:Application Support|[^/\\\s"'\x60<>()[\]]+)){0,32}[/\\]attachments[/\\]([a-z\d_-]{1,128})(?:\.[a-z\d]{1,10})?(?:[:#]L?\d+(?:-L?\d+)?)?(?![\w/\\-]|\.\w)/gi;

function withoutAttachmentPaths(text: string, attached: ReadonlySet<string>) {
  if (!attached.size || !/attachments/i.test(text)) return text;
  return text
    .replace(ATTACHMENT_PATH, (path, id: string) => (attached.has(id) ? "[attachment]" : path))
    .replace(/!?\[[^\]\r\n]{0,255}\]\(\[attachment\]\)/g, "[attachment]");
}

function unsafeFileLabel(name: string) {
  // Date-stamped uploads are common. Only the name is checked here, never published.
  return (
    PRIVATE_PATH.test(name) ||
    /-[a-f\d]{16}\.jsonl$/i.test(name) ||
    sensitive(name.replace(/[-_]1[5-9]\d{11}(?=\.[a-z\d]{1,10}$)/i, "-timestamp"))
  );
}

function unsafeAttachment(attachment: ChatAttachment) {
  if (attachment.type !== "file" && attachment.type !== "image") return true;
  if (unsafeFileLabel(attachment.name) || attachment.mimeType === "application/x-ndjson")
    return true;
  if ("source" in attachment && attachment.source && "appName" in attachment.source) {
    return sensitivePayload({ ...attachment.source, appIconDataUrl: undefined });
  }
  return false;
}

function unsafeRecord(record: ComposerContextRecord, item: UserMessage) {
  switch (record.kind) {
    case WORK_OBJECT_KIND:
      return false;
    case "image":
    case "file":
      return (
        !("attachmentId" in record) ||
        unsafeFileLabel(record.label) ||
        !item.attachments.some(
          (file) =>
            file.id === record.attachmentId &&
            file.type === record.kind &&
            file.name === record.name,
        )
      );
    case "mention":
    case "skill":
      return sensitivePayload(record);
    default:
      return true;
  }
}

function plainPrompt(item: UserMessage) {
  const records = item.context?.records ?? [];
  if (
    item.createdBy !== "user" ||
    (item.creationSource !== "web" && item.creationSource !== "mobile") ||
    item.senderThreadId ||
    item.linkedSender ||
    item.scheduledTaskId ||
    item.workflowScript ||
    item.idleCompaction ||
    item.parentItemId ||
    item.context?.guest ||
    records.some((record) => unsafeRecord(record, item))
  )
    return null;

  // Never publish chip labels or IDs. An unresolved reference may have lost a protected record.
  const prompt = item.text.trim();
  const fallback =
    item.attachments.length || records.some((record) => record.kind === WORK_OBJECT_KIND)
      ? "Shared an attachment with the agent."
      : records.length > 0
        ? "Shared context with the agent."
        : "";
  if (isAttachmentOnlyBootstrapPrompt(prompt)) return fallback;
  if (!/t3-context:/i.test(prompt)) return prompt || fallback;
  const text = replaceComposerContextReferences(prompt, (ref) =>
    records.some((record) => record.kind === ref.kind && record.contextId === ref.contextId)
      ? ""
      : ref.source,
  ).trim();
  return text || fallback;
}

function definitelyPrivate(item: OrchestrationV2TurnItem) {
  if (item.type === "user_message" || item.type === "assistant_message")
    return isPrivateMessage(item);
  if (item.type !== "user_input_request" || !item.questionAnswer) return false;
  const { answers, attachmentsByQuestionId } = item.questionAnswer;
  return isPrivateMarker(JSON.stringify([answers, attachmentsByQuestionId]));
}

// Tool output, diffs and command bodies often contain the very strings this feature filters.
// Check the source of the work without interpreting code as a conversation.
function unsafeWork(item: OrchestrationV2TurnItem) {
  if (
    item.toolSurface ||
    item.deferredWork ||
    (item.toolSource &&
      (item.toolSource.kind !== "integration" || PROTECTED_TOOL.test(item.toolSource.key)))
  )
    return true;
  switch (item.type) {
    case "secret_request":
    case "handoff":
    case "handoff_request":
    case "link_request":
    case "fork":
      return true;
    case "file_change":
      return PRIVATE_PATH.test(item.fileName);
    case "dynamic_tool": {
      if (!item.toolName || PROTECTED_TOOL.test(item.toolName)) return true;
      const input = item.input;
      if (!input || typeof input !== "object") return false;
      return ["path", "file_path", "filePath"].some((key) => {
        const path = Reflect.get(input, key);
        return typeof path === "string" && PRIVATE_PATH.test(path);
      });
    }
    case "user_input_request":
      return sensitivePayload(item.questionAnswer);
    case "subagent":
      return !!item.remoteChild;
    default:
      return false;
  }
}

function clip(text: string, limit: number) {
  return text.slice(0, splitsSurrogatePair(text, limit) ? limit - 1 : limit);
}

const encoder = new TextEncoder();
function jsonBytes(value: unknown) {
  return encoder.encode(JSON.stringify(value)).byteLength;
}

export function projectPublicTranscript(
  transcript: OrchestrationV2ThreadTranscript,
  currentRun?: RunId,
): PublicTranscript {
  const { threadId, items } = transcript;
  // Only definite privacy revokes the native archive. A possible secret still blocks publishing.
  if (isPrivateMarker(transcript.title) || items.some(({ item }) => definitelyPrivate(item)))
    return { kind: "private" };
  if (isMovedThreadId(threadId) || sensitive(transcript.title)) return { kind: "skip" };

  const prose = new Map<OrchestrationV2TurnItem, string>();
  const attached = new Set<string>();
  const userRuns = new Set<RunId>();
  let usedIntegration = false;
  const lastReply = new Map<RunId, OrchestrationV2TurnItem>();
  for (const { visibility, sourceThreadId, item } of items) {
    if (
      visibility !== "local" ||
      sourceThreadId !== threadId ||
      item.threadId !== threadId ||
      unsafeWork(item)
    )
      return { kind: "skip" };
    if (
      currentRun &&
      item.runId === currentRun &&
      item.type === "dynamic_tool" &&
      !item.parentItemId
    )
      usedIntegration = true;
    // Providers without phases may finish an interim message before starting more work.
    if (
      item.runId &&
      !item.parentItemId &&
      (item.type === "command_execution" ||
        item.type === "dynamic_tool" ||
        item.type === "file_change" ||
        item.type === "file_search" ||
        item.type === "web_search" ||
        item.type === "reasoning" ||
        item.type === "user_message")
    )
      lastReply.delete(item.runId);
    if (item.type !== "user_message" && item.type !== "assistant_message") continue;
    if ((item.type === "assistant_message" && !item.runId) || item.textOmitted)
      return { kind: "skip" };
    for (const file of item.attachments ?? []) {
      if (unsafeAttachment(file)) return { kind: "skip" };
      attached.add(file.id);
    }
    const body = item.type === "user_message" ? plainPrompt(item) : item.text.trim();
    if (body === null) return { kind: "skip" };
    const text = withoutAttachmentPaths(body, attached);
    if (sensitive(text)) return { kind: "skip" };
    if (text) prose.set(item, text);
    if (item.type === "user_message") {
      if (text && item.runId) userRuns.add(item.runId);
    } else if (item.runId && !item.parentItemId && !item.delivery) lastReply.set(item.runId, item);
  }

  const title = clip(transcript.title.trim().replace(/\s+/g, " "), 160) || "Untitled session";
  const messages: PublicMessage[] = [];
  const prompts: PublicMessage[] = [];
  let answered = false;
  // The maximum omitted count reserves room for its digits before walking newest to oldest.
  let remaining = MAX_BYTES - jsonBytes({ kind: "public", title, omitted: items.length, messages });
  let omitted = 0;
  for (let index = items.length - 1; index >= 0; index--) {
    const { item } = items[index]!;
    if (item.type !== "user_message" && item.type !== "assistant_message") continue;
    if (
      item.type === "assistant_message" &&
      (!item.runId ||
        !userRuns.has(item.runId) ||
        item.parentItemId ||
        item.streaming ||
        item.delivery ||
        item.status !== "completed" ||
        (item.phase ? item.phase !== "final_answer" : lastReply.get(item.runId) !== item))
    )
      continue;
    const full = prose.get(item);
    if (!full) continue;
    if (omitted || messages.length === MAX_MESSAGES) {
      omitted++;
      continue;
    }
    const text = clip(full, MAX_TEXT);
    const message = {
      role: item.type === "user_message" ? "user" : "assistant",
      text,
      timestamp: DateTime.formatIso(item.startedAt ?? item.completedAt ?? item.updatedAt),
      truncated: text.length < full.length,
    } satisfies PublicMessage;
    remaining -= jsonBytes(message) + (messages.length ? 1 : 0);
    if (remaining < 0) omitted++;
    else {
      messages.push(message);
      if (currentRun && item.runId === currentRun && !message.truncated) {
        if (message.role === "user") prompts.push(message);
        else if (!prompts.length) answered = true;
      }
    }
  }
  if (!messages.some((message) => message.role === "user")) return { kind: "skip" };
  return {
    kind: "public",
    title,
    omitted,
    messages: messages.reverse(),
    ...(prompts.length ? { turn: { prompts, answered, usedIntegration } } : {}),
  };
}
