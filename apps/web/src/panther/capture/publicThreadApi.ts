import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { pantherTurnDigest } from "@t3tools/shared/panther/turnDigest";
import * as Schema from "effect/Schema";

import { sessionActivity } from "../home/homeLogic";
import type { SessionStatus } from "../links/itemSessionsApi";
import { requestTitlecat, titlecatErrorCode } from "../titlecat/titlecatAdmin";
import type { Publication } from "./publicThreads";
import { VisualId } from "./threadPresentation";
import type { projectPublicTranscript } from "./publicTranscript";

const id = Schema.String.check(Schema.isPattern(/^thread:[a-f0-9]{32}$/));
const archiveProtocol = Schema.optionalKey(Schema.Int);
const IndexCursor = Schema.Struct({ id, updatedAt: Schema.String });
const index = Schema.decodeUnknownSync(
  Schema.Struct({
    archiveProtocol,
    nextCursor: Schema.optionalKey(IndexCursor),
    threads: Schema.Array(
      Schema.Struct({
        environmentId: EnvironmentId,
        threadId: ThreadId,
        id,
        updatedAt: Schema.String,
        version: Schema.Int,
        projectionVersion: Schema.Int,
        status: Schema.Literals(["working", "needs-you", "idle"]),
        completed: Schema.Boolean,
        settled: Schema.optionalKey(Schema.Boolean),
        needsArchive: Schema.optionalKey(Schema.Boolean),
      }),
    ).check(Schema.isMaxLength(3000)),
  }),
);
const decodeVersion = Schema.decodeUnknownSync(
  Schema.Struct({
    archiveProtocol,
    privateVersion: Schema.NullOr(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
    version: Schema.optionalKey(Schema.Int),
  }),
);
const receipt = Schema.decodeUnknownSync(
  Schema.Struct({
    ok: Schema.Literal(true),
    archiveProtocol,
    id,
    version: Schema.optionalKey(Schema.Int),
    missingOutputs: Schema.optionalKey(Schema.Array(VisualId).check(Schema.isMaxLength(256))),
    readItemKey: Schema.optionalKey(Schema.String),
    readItemKeys: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(12))),
  }),
);
const progress = Schema.decodeUnknownSync(
  Schema.Struct({
    ok: Schema.Literal(true),
    accepted: Schema.Array(Schema.Struct({ id, version: Schema.Int })),
  }),
);

const projectionVersion = 3;
let supportsArchive: boolean | undefined;

async function readIndex(
  signal: AbortSignal,
  ref?: ScopedThreadRef,
  cursor?: typeof IndexCursor.Type,
) {
  return requestTitlecat<unknown>("/api/sessions/thread-index", {
    method: "POST",
    body: {
      projectionVersion,
      ...(ref ? { environmentId: ref.environmentId, threadId: ref.threadId } : {}),
      ...(cursor ? { cursor } : {}),
    },
    read: true,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
}

export async function publishedThreads(signal: AbortSignal): Promise<Publication[]> {
  let listing = index(await readIndex(signal));
  const rows = [...listing.threads];
  const seen = new Set<string>();
  while (listing.nextCursor) {
    const cursor = listing.nextCursor;
    if (seen.has(cursor.id)) throw new Error("Repeated thread index cursor");
    seen.add(cursor.id);
    listing = index(await readIndex(signal, undefined, cursor));
    rows.push(...listing.threads);
  }
  supportsArchive = listing.archiveProtocol === 1;
  return rows.map((row) => ({
    ref: scopeThreadRef(row.environmentId, row.threadId),
    id: row.id,
    version: row.version,
    status: "public",
    updatedAt: Date.parse(row.updatedAt),
    activity: row.status,
    completed: row.completed,
    settled: row.settled ?? false,
    ...(supportsArchive
      ? { archive: row.needsArchive ? ("backfill" as const) : ("ready" as const) }
      : {}),
    repair: row.projectionVersion < projectionVersion,
  }));
}

export async function threadVersion(ref: ScopedThreadRef, signal: AbortSignal) {
  const info = decodeVersion(await readIndex(signal, ref));
  supportsArchive = info.archiveProtocol === 1;
  return info;
}

export async function refreshLiveThreads(
  sessions: ReadonlyArray<{ id: string; version: number; status: SessionStatus }>,
  signal: AbortSignal,
) {
  const response = await requestTitlecat<unknown>("/api/sessions/thread-progress", {
    method: "POST",
    body: { sessions },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  return progress(response).accepted;
}

export type TeamSnapshot = Extract<ReturnType<typeof projectPublicTranscript>, { kind: "public" }>;

// Keep the newest exchange together (including its read receipt). The server compares
// the older search rows under the same write lock as the append, even after a relaunch.
async function indexPrefix({ messages }: TeamSnapshot) {
  const count = messages.findLastIndex((message) => message.role === "user");
  if (count < 1) return;
  const rows = messages
    .slice(0, count)
    .map((item) => [item.role, item.timestamp, item.truncated, item.text, item.view ?? null]);
  const encoded = JSON.stringify(rows, (_, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : value,
  );
  if (encoded.length < 1024) return;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(encoded));
  const digest = Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, "0")).join("");
  return { count, digest };
}

export async function publish(
  shell: EnvironmentThreadShell,
  snapshot: TeamSnapshot,
  updatedAt: string,
  signal: AbortSignal,
  baseVersion: number | undefined,
  approvedPrivateVersion?: string,
) {
  const status = sessionActivity(shell)?.state ?? "idle";
  const completed =
    status === "idle" && shell.latestRun?.status === "completed" && !snapshot.incomplete;
  const turnDigest =
    completed &&
    shell.latestRun &&
    snapshot.turn?.answered &&
    snapshot.turn.usedIntegration &&
    !shell.source.latestRunBackgroundWake
      ? await pantherTurnDigest(
          scopeThreadRef(shell.environmentId, shell.id),
          shell.latestRun.runId,
        )
      : undefined;
  const outcome = shell.latestRun?.status;
  const settled = shell.settledOverride === "settled";
  if (supportsArchive === undefined && settled) {
    await threadVersion(scopeThreadRef(shell.environmentId, shell.id), signal);
  }
  const prefix =
    supportsArchive && baseVersion && !approvedPrivateVersion
      ? await indexPrefix(snapshot)
      : undefined;
  const send = (retain?: typeof prefix) =>
    requestTitlecat<unknown>("/api/sessions/sync-thread", {
      method: "POST",
      body: {
        environmentId: shell.environmentId,
        threadId: shell.id,
        title: snapshot.title,
        updatedAt,
        status,
        completed,
        ...(supportsArchive ? { settled } : {}),
        projectionVersion,
        ...(status === "idle" &&
        (outcome === "failed" || outcome === "interrupted" || outcome === "cancelled")
          ? { outcome }
          : {}),
        ...(baseVersion ? { baseVersion } : {}),
        ...(snapshot.incomplete ? { incomplete: true } : {}),
        ...(turnDigest ? { turnDigest } : {}),
        ...(retain ? { prefix: retain } : {}),
        messages: retain ? snapshot.messages.slice(retain.count) : snapshot.messages,
        omitted: snapshot.omitted,
        ...(approvedPrivateVersion ? { approvedPrivateVersion } : {}),
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    });
  const saved = receipt(
    await send(prefix).catch((error: unknown) => {
      if (prefix && titlecatErrorCode(error) === "index_mismatch") return send();
      throw error;
    }),
  );
  supportsArchive = saved.archiveProtocol === 1;
  return {
    entry: {
      ref: scopeThreadRef(shell.environmentId, shell.id),
      id: saved.id,
      ...(saved.version ? { version: saved.version } : {}),
      updatedAt: Date.parse(updatedAt),
      status: snapshot.incomplete ? "retry" : "public",
      activity: status,
      settled,
      ...(supportsArchive
        ? {
            archive: "upload" as const,
            // Checkpoints and late tool details can change after the final answer without
            // changing any searchable prose or advancing the server's index version.
            archiveStamp:
              status === "idle"
                ? JSON.stringify([shell.updatedAt, shell.visibleItemCount])
                : status,
            incomplete: !!snapshot.incomplete,
          }
        : {}),
      completed,
    } satisfies Publication,
    missing: saved.missingOutputs,
    reads: saved.readItemKeys ?? (saved.readItemKey ? [saved.readItemKey] : []),
  };
}
