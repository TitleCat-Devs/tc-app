import * as Schema from "effect/Schema";

import { decodeTitlecatResponse, requestTitlecat } from "../titlecat/titlecatAdmin";
import type { ItemRef } from "./itemRef";

export type SessionStatus = "working" | "needs-you" | "idle";

const ItemRefSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  title: Schema.String,
  url: Schema.optionalKey(Schema.String),
  group: Schema.optionalKey(Schema.String),
  snippet: Schema.optionalKey(Schema.String),
});

const ItemSessionSchema = Schema.Struct({
  owner: Schema.String,
  ownerName: Schema.NullOr(Schema.String),
  mine: Schema.Boolean,
  private: Schema.Boolean,
  status: Schema.String,
  updatedAt: Schema.String,
  title: Schema.NullOr(Schema.String),
  environmentId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  items: Schema.Array(ItemRefSchema),
});

/** A session linked to work items, as a teammate sees it; another's private one has no title or thread. */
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

/** Without `withItems` only title, privacy and status change; the server keeps the links it has. */
export async function putItemSession(report: SessionReport, withItems: boolean): Promise<void> {
  const { items, ...state } = report;
  await requestTitlecat("/api/item-sessions", {
    method: "PUT",
    body: withItems ? { ...state, items: items.slice(0, MAX_SESSION_ITEMS) } : state,
    read: true,
  });
}

export async function deleteItemSession(environmentId: string, threadId: string): Promise<void> {
  await requestTitlecat("/api/item-sessions", {
    method: "DELETE",
    body: { environmentId, threadId },
    read: true,
  });
}

export async function queryItemSessions(
  ids: ReadonlyArray<string>,
): Promise<ReadonlyArray<ItemSession>> {
  const response = await requestTitlecat<unknown>("/api/item-sessions/query", {
    method: "POST",
    body: { items: ids.slice(0, MAX_QUERY_IDS) },
    read: true,
  });
  return decodeTitlecatResponse(SessionList, response, "Item sessions").sessions;
}

export async function fetchMySessions(): Promise<ReadonlyArray<ItemSession>> {
  const response = await requestTitlecat<unknown>("/api/item-sessions/mine");
  return decodeTitlecatResponse(SessionList, response, "Your item sessions").sessions;
}

const MAX_HANDOFF_PROMPT = 4_000;

/** Records that the employee started a session from these items with this prompt. */
export async function postHandoff(handoff: {
  readonly environmentId: string;
  readonly threadId: string;
  readonly prompt: string;
  readonly items: ReadonlyArray<ItemRef>;
}): Promise<void> {
  await requestTitlecat("/api/handoffs", {
    method: "POST",
    body: {
      ...handoff,
      prompt: handoff.prompt.slice(0, MAX_HANDOFF_PROMPT),
      items: handoff.items.slice(0, MAX_SESSION_ITEMS),
    },
    read: true,
  });
}

const Suggestions = Schema.Struct({
  suggestions: Schema.Array(Schema.Struct({ prompt: Schema.String })),
});

/** This employee's past prompts for items like these, best first. */
export async function fetchHandoffSuggestions(
  items: ReadonlyArray<ItemRef>,
): Promise<ReadonlyArray<string>> {
  const response = await requestTitlecat<unknown>("/api/handoffs/suggestions", {
    method: "POST",
    body: { items: items.slice(0, MAX_SESSION_ITEMS) },
    read: true,
  });
  return decodeTitlecatResponse(Suggestions, response, "Suggested prompts").suggestions.map(
    (suggestion) => suggestion.prompt,
  );
}
