import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2ThreadTranscript,
  type OrchestrationV2TurnItem,
  type RunId,
} from "@t3tools/contracts";
import { isAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";

import { WORK_OBJECT_KIND } from "../objects/workObject";
import { threadPresentation, type MessageView } from "./threadPresentation";
import { scrubUnverifiedQuotes } from "./sharedQuotes";
import { clip, publicTranscriptText } from "./publicTranscriptText";

const MAX_BYTES = Math.floor(3.8 * 1024 * 1024);
const MAX_MESSAGES = 5_000;
const MAX_TEXT = 64_000;

interface PublicMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly timestamp: string;
  readonly truncated: boolean;
  readonly view?: typeof MessageView.Type;
}

type PublicTranscript =
  | { readonly kind: "skip" }
  | {
      readonly kind: "public";
      readonly title: string;
      readonly omitted: number;
      readonly incomplete?: true;
      readonly messages: ReadonlyArray<PublicMessage>;
      readonly turn?: {
        readonly prompts: ReadonlyArray<PublicMessage>;
        readonly answered: boolean;
        readonly usedIntegration: boolean;
      };
    };

type UserMessage = Extract<OrchestrationV2TurnItem, { type: "user_message" }>;
type AssistantMessage = Extract<OrchestrationV2TurnItem, { type: "assistant_message" }>;

export function userAuthored(item: UserMessage, alreadyShared = false) {
  return (
    item.createdBy === "user" &&
    // T3 imports can label a human turn "server". Only restore it for a known
    // publication or an explicit share, never to discover new public threads.
    (item.creationSource === "web" ||
      item.creationSource === "mobile" ||
      (alreadyShared &&
        item.creationSource === "server" &&
        (item.runId !== null || item.status === "completed"))) &&
    !item.senderThreadId &&
    !item.linkedSender &&
    !item.scheduledTaskId &&
    !item.workflowScript &&
    !item.idleCompaction &&
    !item.toolSurface &&
    !item.toolSource &&
    !item.context?.guest
  );
}

function finishedReply(item: AssistantMessage) {
  if (item.toolSurface || item.toolSource || item.streaming || item.delivery) return false;
  if (item.phase) return item.phase === "final_answer" && !isOrchestrationV2WorkActive(item.status);
  return item.status === "completed" || item.status === "interrupted";
}

function plainPrompt(item: UserMessage, attached: ReadonlySet<string>) {
  const prompt = item.text.trim();
  if (!isAttachmentOnlyBootstrapPrompt(prompt)) {
    const text = publicTranscriptText(scrubUnverifiedQuotes(prompt), attached);
    if (text) return text;
  }
  const records = item.context?.records ?? [];
  if (item.attachments.length || records.some((record) => record.kind === WORK_OBJECT_KIND))
    return "Shared an attachment with the agent.";
  return records.length || prompt ? "Shared context with the agent." : "";
}

const encoder = new TextEncoder();
function jsonBytes(value: unknown) {
  return encoder.encode(JSON.stringify(value)).byteLength;
}

function conversationItems(
  { threadId, items }: OrchestrationV2ThreadTranscript,
  currentRun: RunId | undefined,
  alreadyShared: boolean,
) {
  const attached = new Set<string>();
  const conversation: Array<UserMessage | AssistantMessage | undefined> = [];
  // A steer can start another exchange in the same run. Only the current prompt's
  // phase-less reply is provisional until another message or tool follows it.
  const exchanges = new Map<RunId | null, { provisional?: number }>();
  let usedIntegration = false;
  let incomplete = false;
  for (const { visibility, sourceThreadId, item } of items) {
    if (
      visibility !== "local" ||
      sourceThreadId !== threadId ||
      item.threadId !== threadId ||
      item.parentItemId ||
      item.deferredWork
    )
      continue;
    const run = item.runId;
    if (item.type === "user_message") {
      if (!userAuthored(item, alreadyShared)) {
        exchanges.delete(run);
        continue;
      }
      exchanges.set(run, {});
      for (const file of item.attachments) attached.add(file.id);
      if (item.textOmitted) incomplete = true;
      else if (item.text.trim() || item.attachments.length || item.context?.records.length)
        conversation.push(item);
      continue;
    }

    const exchange = exchanges.get(run);
    if (!exchange) continue;
    if (
      item.type === "dynamic_tool" &&
      run === currentRun &&
      !item.toolSurface &&
      (!item.toolSource || item.toolSource.kind === "integration")
    )
      usedIntegration = true;
    if (item.type === "assistant_message") {
      if (!finishedReply(item)) continue;
      for (const file of item.attachments ?? []) attached.add(file.id);
      if (item.textOmitted) {
        incomplete = true;
        continue;
      }
      if (!item.text.trim()) continue;
      if (exchange.provisional !== undefined) conversation[exchange.provisional] = undefined;
      if (item.phase === "final_answer") delete exchange.provisional;
      else exchange.provisional = conversation.length;
      conversation.push(item);
    } else if (
      exchange.provisional !== undefined &&
      (item.type === "command_execution" ||
        item.type === "dynamic_tool" ||
        item.type === "file_change" ||
        item.type === "file_search" ||
        item.type === "web_search" ||
        item.type === "reasoning")
    ) {
      conversation[exchange.provisional] = undefined;
      delete exchange.provisional;
    }
  }

  return { conversation, attached, incomplete, usedIntegration };
}

function projectMessage(item: UserMessage | AssistantMessage, attached: ReadonlySet<string>) {
  const full =
    item.type === "user_message"
      ? plainPrompt(item, attached)
      : publicTranscriptText(scrubUnverifiedQuotes(item.text), attached);
  if (!full) return;
  const text = clip(full, MAX_TEXT);
  return {
    role: item.type === "user_message" ? "user" : "assistant",
    text,
    timestamp: DateTime.formatIso(item.startedAt ?? item.completedAt ?? item.updatedAt),
    truncated: text.length < full.length,
  } satisfies PublicMessage;
}

export function projectPublicTranscript(
  transcript: OrchestrationV2ThreadTranscript,
  currentRun?: RunId,
  includeTimeline = false,
  alreadyShared = false,
): PublicTranscript {
  const { conversation, attached, incomplete, usedIntegration } = conversationItems(
    transcript,
    currentRun,
    alreadyShared,
  );
  const promptIndex = conversation.findLastIndex((item) => item?.type === "user_message");
  const latest = conversation[promptIndex];
  const prompt = latest && projectMessage(latest, attached);
  if (!prompt) return { kind: "skip" };

  const title =
    clip(publicTranscriptText(transcript.title, attached).replace(/\s+/g, " "), 160) ||
    "Untitled session";
  const messages: PublicMessage[] = [];
  const prompts: PublicMessage[] = [];
  const kept = new Map<PublicMessage, UserMessage | AssistantMessage>();
  let answered = false;
  const header = {
    kind: "public" as const,
    title,
    ...(incomplete ? { incomplete: true as const } : {}),
  };
  // Reserve the newest prompt even if a provider emits enough final replies to fill the budget.
  let remaining =
    MAX_BYTES - jsonBytes({ ...header, omitted: conversation.length, messages: [prompt] });
  // Reserve one full result group so older prose cannot crowd out the latest chart.
  const resultBudget =
    includeTimeline &&
    transcript.items.some(
      ({ item }) => item.type === "dynamic_tool" || item.type === "proposed_plan",
    )
      ? 96 * 1024
      : 0;
  const viewBytes = includeTimeline ? 64 : 0;
  remaining -= viewBytes;
  let omitted = 0;
  for (let index = conversation.length - 1; index >= 0; index--) {
    const item = conversation[index];
    if (!item) continue;
    const message = index === promptIndex ? prompt : projectMessage(item, attached);
    if (!message) continue;
    if (index !== promptIndex) {
      const capacity = index > promptIndex ? MAX_MESSAGES - 1 : MAX_MESSAGES;
      const cost = jsonBytes(message) + 1 + viewBytes;
      if (omitted || messages.length === capacity || remaining - cost < resultBudget) {
        omitted++;
        continue;
      }
      remaining -= cost;
    }
    messages.push(message);
    if (includeTimeline) kept.set(message, item);
    if (currentRun && item.runId === currentRun && !message.truncated) {
      if (message.role === "user") prompts.push(message);
      else if (!prompts.length) answered = true;
    }
  }
  const presentation = includeTimeline
    ? threadPresentation(transcript, new Set(kept.values()), attached, remaining)
    : undefined;
  if (presentation) {
    for (let n = 0; n < messages.length; n++) {
      const message = messages[n]!;
      const item = kept.get(message)!;
      const row = presentation.views.get(item);
      if (!row) continue;
      let text = message.text;
      if (item.type === "assistant_message" && text.includes("generated_images")) {
        for (const path of presentation.paths.get(item.runId) ?? []) {
          const escaped = path.replaceAll("\\", "/").replace(/[%?#&\r\n]/g, encodeURIComponent);
          text = text
            .replaceAll("![](<" + escaped + ">)", "")
            .replaceAll(escaped, "[image]")
            .replaceAll(path, "[image]")
            .trim();
        }
      }
      messages[n] = {
        ...message,
        text: text || "Generated an image.",
        view: { run: row.run, items: row.items },
      };
    }
  }
  return {
    ...header,
    omitted,
    messages: messages.reverse(),
    ...(prompts.length ? { turn: { prompts, answered, usedIntegration } } : {}),
  };
}
