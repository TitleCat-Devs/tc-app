import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { pantherTurnDigest } from "@t3tools/shared/panther/turnDigest";
import * as Schema from "effect/Schema";

import { sessionActivity } from "../home/homeLogic";
import type { SessionStatus } from "../links/itemSessionsApi";
import { requestTitlecat } from "../titlecat/titlecatAdmin";
import type { Publication } from "./publicThreads";
import { VisualId } from "./threadPresentation";
import type { projectPublicTranscript } from "./publicTranscript";

const id = Schema.String.check(Schema.isPattern(/^thread:[a-f0-9]{32}$/));
const index = Schema.decodeUnknownSync(
  Schema.Struct({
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
      }),
    ).check(Schema.isMaxLength(3000)),
  }),
);
const decodeVersion = Schema.decodeUnknownSync(
  Schema.Struct({
    privateVersion: Schema.NullOr(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
    version: Schema.optionalKey(Schema.Int),
  }),
);
const receipt = Schema.decodeUnknownSync(
  Schema.Struct({
    ok: Schema.Literal(true),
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

async function readIndex(signal: AbortSignal, ref?: ScopedThreadRef) {
  return requestTitlecat<unknown>("/api/sessions/thread-index", {
    method: "POST",
    body: {
      projectionVersion,
      ...(ref ? { environmentId: ref.environmentId, threadId: ref.threadId } : {}),
    },
    read: true,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
}

export async function publishedThreads(signal: AbortSignal): Promise<Publication[]> {
  return index(await readIndex(signal)).threads.map((row) => ({
    ref: scopeThreadRef(row.environmentId, row.threadId),
    id: row.id,
    version: row.version,
    status: "public",
    updatedAt: Date.parse(row.updatedAt),
    activity: row.status,
    completed: row.completed,
    repair: row.projectionVersion < projectionVersion,
  }));
}

export async function threadVersion(ref: ScopedThreadRef, signal: AbortSignal) {
  return decodeVersion(await readIndex(signal, ref));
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
  const saved = receipt(
    await requestTitlecat<unknown>("/api/sessions/sync-thread", {
      method: "POST",
      body: {
        environmentId: shell.environmentId,
        threadId: shell.id,
        title: snapshot.title,
        updatedAt,
        status,
        completed,
        projectionVersion,
        ...(status === "idle" &&
        (outcome === "failed" || outcome === "interrupted" || outcome === "cancelled")
          ? { outcome }
          : {}),
        ...(baseVersion ? { baseVersion } : {}),
        ...(snapshot.incomplete ? { incomplete: true } : {}),
        ...(turnDigest ? { turnDigest } : {}),
        messages: snapshot.messages,
        omitted: snapshot.omitted,
        ...(approvedPrivateVersion ? { approvedPrivateVersion } : {}),
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    }),
  );
  return {
    entry: {
      ref: scopeThreadRef(shell.environmentId, shell.id),
      id: saved.id,
      ...(saved.version ? { version: saved.version } : {}),
      updatedAt: Date.parse(updatedAt),
      status: snapshot.incomplete ? "retry" : "public",
      activity: status,
      completed,
    } satisfies Publication,
    missing: saved.missingOutputs,
    reads: saved.readItemKeys ?? (saved.readItemKey ? [saved.readItemKey] : []),
  };
}
