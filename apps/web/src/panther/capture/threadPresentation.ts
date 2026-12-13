import type {
  AssetResource,
  OrchestrationV2ThreadTranscript,
  OrchestrationV2TurnItem,
  RunId,
} from "@t3tools/contracts";
import { htmlRenderFileName } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { clip, publicTranscriptText } from "./publicTranscriptText";

export const VisualId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/));
const TimelineItem = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("html_render"),
    timestamp: Schema.String,
    attachmentId: VisualId,
    title: Schema.String,
    height: Schema.Int,
    heights: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.Int, Schema.Int]))),
  }),
  Schema.Struct({
    type: Schema.Literal("image"),
    timestamp: Schema.String,
    attachmentId: VisualId,
  }),
  Schema.Struct({
    type: Schema.Literals(["proposed_plan", "send_to_user"]),
    timestamp: Schema.String,
    text: Schema.String,
  }),
]);
export const MessageView = Schema.Struct({
  run: Schema.Int,
  items: Schema.Array(TimelineItem),
});
type TimelineItem = typeof TimelineItem.Type;
type Tool = Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>;

// Even a convincing Markdown link must never cause us to upload a local file.
// Only the provider's completed image-generation result can identify its output.
export function generatedImagePath(item: Tool) {
  const output = item.output;
  if (
    item.status !== "completed" ||
    item.toolName !== "image_gen.imagegen" ||
    !output ||
    typeof output !== "object" ||
    !("status" in output) ||
    output.status !== "completed" ||
    !("savedPath" in output) ||
    typeof output.savedPath !== "string" ||
    "failure" in output
  )
    return;
  const path = output.savedPath;
  if (
    !/^(?:[a-z]:)?[\\/](?:[^\\/\0\r\n]+[\\/])*generated_images[\\/][a-z0-9_-]+[\\/](?:ig_)?[a-f0-9-]{32,128}\.(?:png|jpe?g|webp|gif)$/i.test(
      path,
    ) ||
    path.split(/[\\/]/).some((part) => part === "." || part === "..")
  )
    return;
  const key = path
    .split(/[\\/]/)
    .at(-1)
    ?.replace(/^ig_/i, "")
    .split(".")[0]
    ?.replaceAll("-", "")
    .slice(-32)
    .toLowerCase();
  if (key?.length === 32) return { path, key };
}

// Match attachmentStore.toSafeThreadAttachmentSegment. Do not copy the machine's
// thread prefix or any signed URL into a team message.
export function attachmentKey(threadId: string, id: string, html = false) {
  const safe = threadId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 80)
    .replace(/[-_]+$/g, "");
  const prefix = (safe === "pending" ? "_pending" : safe) + "-";
  if (!safe || !id.startsWith(prefix)) return;
  if (html && !id.endsWith("-html")) return;
  return /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:-[a-z0-9]{1,10})?$/
    .exec(id.slice(prefix.length))?.[1]
    ?.replaceAll("-", "");
}

function displayItem(
  item: OrchestrationV2TurnItem,
  attached: ReadonlySet<string>,
): { display: TimelineItem; asset?: AssetResource } | undefined {
  if (item.status !== "completed") return;
  const timestamp = DateTime.formatIso(item.startedAt ?? item.completedAt ?? item.updatedAt);
  if (item.type === "proposed_plan" && !item.streaming) {
    const text = clip(publicTranscriptText(item.markdown, attached), 64_000);
    return text ? { display: { type: "proposed_plan", text, timestamp } } : undefined;
  }
  if (item.type !== "dynamic_tool") return;
  const sent = sentMessageFromToolItem(item);
  if (sent) {
    const text = clip(publicTranscriptText(sent, attached), 64_000);
    return text ? { display: { type: "send_to_user", text, timestamp } } : undefined;
  }
  const html = htmlRenderFromToolItem(item);
  if (html) {
    const attachmentId = attachmentKey(item.threadId, html.attachmentId, true);
    if (!attachmentId) return;
    const title = clip(publicTranscriptText(html.title, attached), 200) || "Visual";
    return {
      display: { type: "html_render", timestamp, ...html, attachmentId, title },
      asset: {
        _tag: "attachment",
        attachmentId: html.attachmentId,
        mimeType: "text/html",
        fileName: htmlRenderFileName(html.title),
        disposition: "inline",
      },
    };
  }
  const image = generatedImagePath(item);
  if (image) {
    return {
      display: { type: "image", timestamp, attachmentId: image.key },
      asset: {
        _tag: "media-file",
        threadId: item.threadId,
        path: image.path,
        hostOnly: true,
      },
    };
  }
}

interface Row {
  readonly run: number;
  readonly items: TimelineItem[];
  bytes: number;
}

const encoder = new TextEncoder();

// Associate results with their preceding *retained* message. One page of the transcript
// therefore carries complete turns without renumbering messages, search hits or cursors.
export function threadPresentation(
  transcript: OrchestrationV2ThreadTranscript,
  kept: ReadonlySet<OrchestrationV2TurnItem>,
  attached: ReadonlySet<string>,
  budget: number,
) {
  const resources = new Map<string, AssetResource>();
  const views = new Map<OrchestrationV2TurnItem, Row>();
  const runs = new Map<RunId | null, Row>();
  const paths = new Map<RunId | null, string[]>();
  const candidates: Array<{ row: Row; item: OrchestrationV2TurnItem }> = [];
  for (const { visibility, sourceThreadId, sourceItemId, item } of transcript.items) {
    if (
      visibility !== "local" ||
      sourceThreadId !== transcript.threadId ||
      sourceItemId !== item.id ||
      item.threadId !== transcript.threadId ||
      item.parentItemId ||
      item.deferredWork
    )
      continue;
    const run = item.runId;
    if (item.type === "user_message" && !kept.has(item)) {
      runs.delete(run);
      continue;
    }
    const previous = runs.get(run);
    if (kept.has(item)) {
      const row = { run: previous?.run ?? views.size + 1, items: [], bytes: 0 };
      views.set(item, row);
      runs.set(run, row);
      continue;
    }
    if (previous && (item.type === "dynamic_tool" || item.type === "proposed_plan"))
      candidates.push({ row: previous, item });
  }
  // Prefer the newest results when a long conversation reaches the wire limit.
  for (const { row, item } of candidates.reverse()) {
    const result = displayItem(item, attached);
    if (!result) continue;
    const { display, asset } = result;
    if (asset?._tag === "media-file") {
      const known = paths.get(item.runId) ?? [];
      known.push(asset.path);
      paths.set(item.runId, known);
    }
    if (row.items.length >= 128 || budget < 64) continue;
    const bytes = encoder.encode(JSON.stringify(display)).length + 1;
    if (bytes > budget || row.bytes + bytes > 95_000) continue;
    if ("attachmentId" in display && asset) {
      if (resources.size >= 256 || resources.has(display.attachmentId)) continue;
      resources.set(display.attachmentId, asset);
    }
    budget -= bytes;
    row.bytes += bytes;
    row.items.push(display);
  }
  for (const row of views.values()) row.items.reverse();
  return { resources, views, paths };
}
