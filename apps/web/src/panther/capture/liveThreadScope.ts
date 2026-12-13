import { turnItemOutputImages } from "@t3tools/client-runtime/work-log/item-detail";
import {
  type AssetResource,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadHistoryPage,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import { htmlRenderFileName } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";

import { publicDisplayText } from "./publicTranscriptText";
import { attachmentKey, generatedImagePath } from "./threadPresentation";

const noAttachments: ReadonlySet<string> = new Set();
const credentials =
  /^(?:(?:(?:access|refresh|id|auth|bearer)[_-]?)?token|password|passwd|api[_-]?key|authorization|cookie|set-cookie|(?:client[_-]?)?secret|secret[_-]?(?:access[_-]?)?key|private[_-]?key)$/i;

// Apply this to encoded T3 records so dates, optional fields and compact bodies
// keep the exact wire representation used by the linked-thread reducer.
export function encodeTeamPacket(packet: unknown) {
  return JSON.stringify(packet, (key, value: unknown) => {
    if (key === "guestShare") return undefined;
    if (typeof value !== "string") return value;
    if (credentials.test(key)) return "[redacted]";
    return publicDisplayText(value, noAttachments);
  });
}

// The viewer can name only records and cursors we actually sent on this subscription.
// Paths and the machine to fetch them from never come from the inbound request.
export function liveThreadScope(threadId: ThreadId) {
  const items = new Map<string, TurnItemId>();
  const commands = new Set<string>();
  const assets = new Map<string, AssetResource>();
  const cursors = new Set<string>();
  const remember = (item: OrchestrationV2TurnItem) => {
    if (item.threadId !== threadId) throw new Error("Wrong thread item");
    items.set(item.id, item.id);
    if (item.type === "command_execution") commands.add(item.id);
    if (item.type === "user_message" || item.type === "assistant_message") {
      for (const file of item.attachments ?? []) {
        if (!attachmentKey(threadId, file.id)) continue;
        assets.set(file.id, {
          _tag: "attachment",
          attachmentId: file.id,
          mimeType: file.mimeType,
          fileName: file.name,
        });
      }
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
  };
  const visible = (rows: readonly OrchestrationV2ProjectedTurnItem[]) =>
    rows.filter((row) => {
      if (row.sourceThreadId !== threadId || row.item.threadId !== threadId) return false;
      remember(row.item);
      return true;
    });

  return {
    item: (id: string, command: boolean) =>
      command && !commands.has(id) ? undefined : items.get(id),
    asset: (id: string) => assets.get(id),
    hasCursor: (cursor: string) => cursors.has(cursor),
    remember,
    packet(packet: OrchestrationV2ThreadStreamItem): OrchestrationV2ThreadStreamItem {
      if (packet.kind === "snapshot") {
        const { projection, historyCursor } = packet;
        if (projection.thread.id !== threadId || projection.thread.deletedAt)
          throw new Error("Wrong thread snapshot");
        items.clear();
        assets.clear();
        commands.clear();
        cursors.clear();
        if (historyCursor) cursors.add(historyCursor);
        return {
          ...packet,
          projection: {
            ...projection,
            visibleTurnItems: visible(projection.visibleTurnItems),
            turnItems: projection.turnItems.filter((item) => item.threadId === threadId),
            messages: projection.messages.filter((message) => message.threadId === threadId),
          },
        };
      }
      if (packet.kind === "event") {
        const { event } = packet;
        if (event.threadId !== threadId || event.type === "thread.deleted")
          throw new Error("Thread unavailable");
        if (event.type === "turn-item.updated") remember(event.payload);
      }
      return packet;
    },
    history(page: OrchestrationV2ThreadHistoryPage): OrchestrationV2ThreadHistoryPage {
      if (page.nextCursor) cursors.add(page.nextCursor);
      return {
        ...page,
        items: visible(page.items),
        ...(page.messages && {
          messages: page.messages.filter((message) => message.threadId === threadId),
        }),
      };
    },
  };
}
