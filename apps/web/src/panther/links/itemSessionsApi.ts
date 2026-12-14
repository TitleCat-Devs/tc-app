import * as Schema from "effect/Schema";

import { decodeTitlecatResponse, requestTitlecat } from "../titlecat/titlecatAdmin";
import type { ItemRef } from "./itemRef";

export type SessionStatus = "working" | "needs-you" | "idle";

const ItemRefSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  title: Schema.String,
  url: Schema.optionalKey(Schema.String),
  slackRootId: Schema.optionalKey(Schema.String),
  group: Schema.optionalKey(Schema.String),
  snippet: Schema.optionalKey(Schema.String),
});

const ItemSessionSchema = Schema.Struct({
  owner: Schema.String,
  ownerName: Schema.NullOr(Schema.String),
  publicThreadId: Schema.optionalKey(Schema.String),
  publicThreadTitle: Schema.optionalKey(Schema.String),
  sharedSessionId: Schema.optionalKey(Schema.String),
  checkpointTitle: Schema.optionalKey(Schema.String),
  transferred: Schema.optionalKey(Schema.Boolean),
  mine: Schema.Boolean,
  private: Schema.Boolean,
  privateVersion: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
  status: Schema.String,
  settled: Schema.optionalKey(Schema.Boolean),
  updatedAt: Schema.String,
  title: Schema.NullOr(Schema.String),
  environmentId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  items: Schema.Array(ItemRefSchema),
});

/** A linked session as the viewer can see it. Private markers appear only in the owner's list. */
export type ItemSession = typeof ItemSessionSchema.Type;

const SessionList = Schema.Struct({ sessions: Schema.Array(ItemSessionSchema) });

export interface SessionReport {
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly private: boolean;
  readonly status: SessionStatus;
  readonly items: ReadonlyArray<ItemRef>;
}

export const MAX_QUERY_IDS = 200;
export const MAX_SESSION_ITEMS = 50;

const decodeDelta = Schema.decodeUnknownSync(
  Schema.Struct({
    ok: Schema.Literal(true),
    delta: Schema.Literal(true),
    privateChange: Schema.optionalKey(
      Schema.NullOr(Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/))),
    ),
    privateVersion: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
    private: Schema.Boolean,
    items: Schema.Array(ItemRefSchema),
  }),
);

export async function putItemSession(
  report: Pick<SessionReport, "environmentId" | "threadId" | "private" | "status"> & {
    privateChange?: string;
    privateRetry?: boolean;
  },
  addItems: ReadonlyArray<ItemRef>,
  removeIds: ReadonlyArray<string>,
  signal: AbortSignal,
  automaticIds: ReadonlyArray<string> = [],
) {
  // A full replacement could erase an agent's concurrent link.
  const result = await requestTitlecat<unknown>("/api/item-sessions", {
    method: "PUT",
    body: {
      environmentId: report.environmentId,
      threadId: report.threadId,
      private: report.private,
      ...(report.private && report.privateChange
        ? { privateChange: report.privateChange, privateRetry: report.privateRetry === true }
        : {}),
      title: report.private ? "Private thread" : "Linked thread",
      status: report.private ? "idle" : report.status,
      addItems: report.private
        ? []
        : addItems.map(({ id, kind, title, url, slackRootId }) => ({
            ...(slackRootId ? { slackRootId } : {}),
            id,
            kind,
            title,
            ...(url ? { url } : {}),
          })),
      removeIds: report.private ? [] : removeIds,
      ...(automaticIds.length && !report.private ? { automaticIds } : {}),
    },
    signal,
  });
  const receipt = decodeDelta(result);
  if (report.private && !receipt.private) throw new Error("Thread privacy was not confirmed.");
  return receipt;
}

export async function deleteItemSession(
  environmentId: string,
  threadId: string,
  signal: AbortSignal,
) {
  await requestTitlecat("/api/item-sessions", {
    method: "DELETE",
    body: { environmentId, threadId },
    signal,
  });
}

export async function queryItemSessions(
  ids: ReadonlyArray<string>,
  signal?: AbortSignal,
): Promise<ReadonlyArray<ItemSession>> {
  const timeout = AbortSignal.timeout(30_000);
  const response = await requestTitlecat<unknown>("/api/item-sessions/query", {
    method: "POST",
    body: { items: ids.slice(0, MAX_QUERY_IDS) },
    read: true,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  return decodeTitlecatResponse(SessionList, response, "Item sessions").sessions;
}

export async function fetchMySessions(): Promise<ReadonlyArray<ItemSession>> {
  const response = await requestTitlecat<unknown>("/api/item-sessions/mine", {
    signal: AbortSignal.timeout(30_000),
  });
  return decodeTitlecatResponse(SessionList, response, "Your item sessions").sessions;
}
