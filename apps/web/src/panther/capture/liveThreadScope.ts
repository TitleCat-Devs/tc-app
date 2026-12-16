import {
  createEnvironmentCommand,
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  turnItemDetailRevision,
  turnItemOutputImages,
} from "@t3tools/client-runtime/work-log/item-detail";
import {
  type AssistantCitation,
  type AssetResource,
  type ChatAttachment,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadHistoryPage,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
  type ScopedThreadRef,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import { htmlRenderFileName } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as Option from "effect/Option";

import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";

import { connectionAtomRuntime } from "../../connection/runtime";
import { publishQuotes, scrubUnverifiedQuotes } from "./sharedQuotes";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import {
  chipTitle,
  readWorkObject,
  SESSION_NOTE_KIND,
  WORK_OBJECT_KIND,
} from "../objects/workObject";
import { publicDisplayText } from "./publicTranscriptText";
import { attachmentKey, generatedImagePath } from "./threadPresentation";

const noAttachments: ReadonlySet<string> = new Set();
const credentials =
  /(?:^|[_-])(?:(?:(?:access|refresh|id|auth|bearer|session|environment|workspace)[_-]?)?token|password|passwd|api[_-]?key|(?:http|proxy)?authorization|cookie|set-cookie|(?:client[_-]?)?secret|secret[_-]?(?:access[_-]?)?key|private[_-]?key|(?:environment|session)[_-]?credential)$/i;

// Apply this to encoded T3 records so dates, optional fields and compact bodies
// keep the exact wire representation used by the linked-thread reducer.
export function encodeTeamPacket(packet: unknown) {
  return JSON.stringify(packet, (key, value: unknown) => {
    if (key === "guestShare" || key === "appIconDataUrl" || /t3-citation:/i.test(key))
      return undefined;
    if (credentials.test(key) && value != null) return "[redacted]";
    if (typeof value !== "string") return value;
    return publicDisplayText(
      /t3-citation:/i.test(value) ? scrubUnverifiedQuotes(value) : value,
      noAttachments,
    );
  });
}

// A chip can carry a private record inline or in an extra file generated for the
// provider. The reader gets its visible reference. Opening it still requires access.
function sharedMessage<
  T extends Pick<OrchestrationV2ConversationMessage, "threadId" | "context" | "attachments">,
>(message: T): T {
  const context = message.context;
  const files = message.attachments.filter((file) => attachmentKey(message.threadId, file.id));
  if (!context?.records.length)
    return files.length === message.attachments.length
      ? message
      : { ...message, attachments: files };
  const hidden = new Set<string>();
  const records = context.records.map((record) => {
    if (!("payload" in record)) return record;
    if (record.kind === SESSION_NOTE_KIND) return { ...record, payload: {} };
    if (record.kind !== WORK_OBJECT_KIND) return record;
    const { payload } = record;
    if (
      payload &&
      typeof payload === "object" &&
      "completeFile" in payload &&
      typeof payload.completeFile === "string"
    )
      hidden.add(payload.completeFile);
    const work = Option.getOrUndefined(readWorkObject(payload));
    return {
      ...record,
      payload: work
        ? {
            kind: work.kind,
            ...(work.id && { id: work.id }),
            title: chipTitle(work),
            source: work.source,
            ...(work.url && { url: work.url }),
            body: "",
          }
        : {},
    };
  });
  const attachments = files.filter(
    (file) =>
      !hidden.has(file.name) ||
      records.some(
        (record) =>
          record.kind === "file" && "attachmentId" in record && record.attachmentId === file.id,
      ),
  );
  return { ...message, context: { ...context, records }, attachments };
}

function sharedItem(item: OrchestrationV2TurnItem) {
  if (item.type === "user_message") return sharedMessage(item);
  if (item.type === "assistant_message" && item.attachments?.length)
    return sharedMessage({ ...item, attachments: item.attachments });
  return item;
}

const quoteSource = createEnvironmentCommand(connectionAtomRuntime, {
  label: "panther:quote-source",
  execute: (payload: Pick<AssistantCitation, "threadId" | "messageId">) =>
    executeConnectedEnvironmentHttpRequest({
      group: "pantherTranscript",
      method: "POST",
      timeoutMs: 8_000,
      url: (urls) => urls.quoteSource(),
      request: ({ client, headers }) => client.quoteSource({ headers, payload }),
    }),
});

// The viewer can name only records and cursors we actually sent on this subscription.
// Paths and the machine to fetch them from never come from the inbound request.
export function liveThreadScope({ environmentId, threadId }: ScopedThreadRef) {
  let generation = 0;
  const items = new Map<string, TurnItemId>();
  const commands = new Set<string>();
  const assets = new Map<string, AssetResource>();
  const attachmentSizes = new Map<string, number>();
  const cursors = new Set<string>();
  const quotes = new Map<string, { readonly text: string }>();
  const shareText = (text: string, signal: AbortSignal) =>
    publishQuotes(text, async (citation) => {
      if (citation.environmentId !== environmentId || citation.threadId !== threadId) return null;
      const cached = quotes.get(citation.messageId);
      if (cached) return cached.text;
      const result = await runAtomCommand(
        appAtomRegistry,
        quoteSource,
        {
          environmentId,
          input: { threadId, messageId: citation.messageId },
        },
        { signal, reportFailure: false, reportDefect: false },
      );
      if (result._tag !== "Success" || typeof result.value !== "string") return null;
      if (quotes.size < 256) quotes.set(citation.messageId, { text: result.value });
      return result.value;
    });
  const sanitizeMessage = async <T extends { readonly text: string }>(
    message: T,
    signal: AbortSignal,
  ) =>
    message.text.includes("t3-citation:")
      ? { ...message, text: await shareText(message.text, signal) }
      : message;

  const rememberFile = (file: ChatAttachment) => {
    if (!attachmentKey(threadId, file.id)) return;
    attachmentSizes.set(file.id, file.sizeBytes);
    assets.set(file.id, {
      _tag: "attachment",
      attachmentId: file.id,
      mimeType: file.mimeType,
      fileName: file.name,
    });
  };
  const remember = (original: OrchestrationV2TurnItem) => {
    const item = sharedItem(original);
    if (item.threadId !== threadId) throw new Error("Wrong thread item");
    items.set(item.id, item.id);
    if (item.type === "command_execution") commands.add(item.id);
    if (item.type === "user_message" || item.type === "assistant_message") {
      item.attachments?.forEach(rememberFile);
    }
    if (item.type === "user_input_request" && item.questionAnswer) {
      for (const files of Object.values(item.questionAnswer.attachmentsByQuestionId))
        files.forEach(rememberFile);
    }
    if (item.type === "dynamic_tool") {
      const html = htmlRenderFromToolItem(item);
      if (html && attachmentKey(threadId, html.attachmentId, true)) {
        assets.set(html.attachmentId, {
          _tag: "attachment",
          attachmentId: html.attachmentId,
          mimeType: "text/html",
          fileName: htmlRenderFileName(html.title),
          disposition: "inline",
        });
      }
      const image = generatedImagePath(item);
      if (image)
        assets.set(image.key, { _tag: "media-file", threadId, path: image.path, hostOnly: true });
      for (const resource of turnItemOutputImages(item)) {
        assets.set(JSON.stringify([item.id, resource.index]), resource);
      }
    }
    return item;
  };
  const detail = async (item: OrchestrationV2TurnItem, signal: AbortSignal) => {
    signal.throwIfAborted();
    const current = generation;
    const itemId = items.get(item.id);
    if (!itemId) throw new Error("Unlisted thread item");
    const revision = turnItemDetailRevision(item);
    const source = orchestrationEnvironment.turnItem({
      environmentId,
      input: { threadId, itemId, revision },
    });
    const cached = appAtomRegistry.get(source);
    const result = await executeAtomQuery(appAtomRegistry, source, {
      label: "Panther thread detail",
      signal,
      refresh:
        revision === "live" ||
        cached._tag === "Failure" ||
        (cached._tag === "Success" && !cached.value.item),
      reportFailure: false,
      reportDefect: false,
    });
    signal.throwIfAborted();
    if (result._tag !== "Success") throw squashAtomCommandFailure(result);
    const full = result.value.item;
    if (!full || full.id !== itemId || full.type !== item.type || current !== generation)
      throw new Error("Missing or mismatched thread detail");
    const safe = remember(full);
    return safe.type === "user_message" ? sanitizeMessage(safe, signal) : safe;
  };
  // T3's compact output keeps HTML references but omits image_gen's savedPath.
  // The Markdown renderer needs that verified path before an inspector is opened.
  const presented = (original: OrchestrationV2TurnItem, signal: AbortSignal) => {
    const item = remember(original);
    if (item.type === "user_message" && item.text.includes("t3-citation:"))
      return sanitizeMessage(item, signal);
    if (
      item.type !== "dynamic_tool" ||
      item.toolName !== "image_gen.imagegen" ||
      item.status !== "completed" ||
      !item.outputOmitted ||
      generatedImagePath(item)
    )
      return item;
    return detail(item, signal).then((full) => {
      const image = full.type === "dynamic_tool" && generatedImagePath(full);
      return image ? { ...item, output: { status: "completed", savedPath: image.path } } : item;
    });
  };
  const local = (record: { readonly threadId: ThreadId }) => record.threadId === threadId;
  const visible = async (
    rows: readonly OrchestrationV2ProjectedTurnItem[],
    signal: AbortSignal,
  ) => {
    const current = generation;
    const included = [];
    for (const row of rows) {
      if (
        row.visibility === "local" &&
        row.sourceThreadId === threadId &&
        row.item.threadId === threadId &&
        row.item.type === "assistant_message" &&
        !row.item.streaming &&
        quotes.size < 256
      ) {
        quotes.set(row.item.messageId, { text: row.item.text });
      }
    }
    for (const row of rows) {
      if (row.visibility !== "local") continue;
      if (row.sourceThreadId !== threadId || row.sourceItemId !== row.item.id)
        throw new Error("Wrong thread item");
      const pending = presented(row.item, signal);
      const item = pending instanceof Promise ? await pending : pending;
      if (current !== generation) throw new Error("Thread snapshot changed");
      included.push(item === row.item ? row : { ...row, item });
    }
    return included;
  };

  return {
    assets,
    attachmentSizes,
    detail,
    item: (id: string, command: boolean) =>
      command && !commands.has(id) ? undefined : items.get(id),
    asset: (id: string) => assets.get(id),
    hasCursor: (cursor: string) => cursors.has(cursor),
    remember,
    async packet(
      packet: OrchestrationV2ThreadStreamItem,
      signal: AbortSignal,
    ): Promise<OrchestrationV2ThreadStreamItem> {
      if (packet.kind === "snapshot") {
        const { projection, historyCursor } = packet;
        if (projection.thread.id !== threadId || projection.thread.deletedAt)
          throw new Error("Wrong thread snapshot");
        generation++;
        items.clear();
        quotes.clear();
        assets.clear();
        attachmentSizes.clear();
        commands.clear();
        cursors.clear();
        if (historyCursor) cursors.add(historyCursor);
        const visibleTurnItems = await visible(projection.visibleTurnItems, signal);
        const visibleById = new Map(visibleTurnItems.map(({ item }) => [item.id, item]));
        const messageIds = new Set(
          visibleTurnItems.flatMap(({ item }) =>
            item.type === "user_message" || item.type === "assistant_message"
              ? [item.messageId]
              : [],
          ),
        );
        const runs = projection.runs.filter(local);
        const runIds = new Set(runs.map((run) => run.id));
        return {
          ...packet,
          projection: {
            ...projection,
            visibleTurnItems,
            turnItems: projection.turnItems
              .filter((item) => local(item) && items.has(item.id))
              .map((item) => visibleById.get(item.id) ?? sharedItem(item)),
            messages: await Promise.all(
              projection.messages
                .filter((message) => local(message) && messageIds.has(message.id))
                .map((message) => sanitizeMessage(sharedMessage(message), signal)),
            ),
            runs,
            attempts: projection.attempts.filter((attempt) => runIds.has(attempt.runId)),
            nodes: projection.nodes.filter(local),
            plans: projection.plans.filter(local),
            subagents: projection.subagents.filter(local),
            checkpoints: projection.checkpoints.filter(local),
            checkpointScopes: projection.checkpointScopes.filter(local),
            providerSessions: [],
            providerThreads: [],
            contextHandoffs: [],
            contextTransfers: [],
          },
        };
      }
      if (packet.kind === "event") {
        const { event } = packet;
        if (event.threadId !== threadId || event.type === "thread.deleted")
          throw new Error("Thread unavailable");
        if (event.type === "turn-item.updated") {
          const payload = await presented(event.payload, signal);
          return { ...packet, event: { ...event, payload } };
        }
        if (event.type === "message.updated") {
          if (!local(event.payload)) throw new Error("Wrong thread message");
          return {
            ...packet,
            event: {
              ...event,
              payload: await sanitizeMessage(sharedMessage(event.payload), signal),
            },
          };
        }
      }
      return packet;
    },
    async history(
      page: OrchestrationV2ThreadHistoryPage,
      signal: AbortSignal,
    ): Promise<OrchestrationV2ThreadHistoryPage> {
      if (page.nextCursor) cursors.add(page.nextCursor);
      return {
        ...page,
        items: await visible(page.items, signal),
        ...(page.messages && {
          messages: await Promise.all(
            page.messages
              .filter(local)
              .map((message) => sanitizeMessage(sharedMessage(message), signal)),
          ),
        }),
        ...(page.subagents && { subagents: page.subagents.filter(local) }),
      };
    },
  };
}
