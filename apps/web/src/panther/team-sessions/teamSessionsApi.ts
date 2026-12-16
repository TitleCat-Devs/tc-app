import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { isChromeSidePanel } from "../chrome-extension/runtime";
import { chromeItemSessionPath } from "../chrome-extension/webItems";
import { MessageView, VisualId } from "../capture/threadPresentation";
import { containsLikelySecret, isPrivateMarker } from "../capture/capturePrivacy";
import {
  requestTitlecat,
  titlecatErrorCode,
  titlecatErrorStatus,
  type TitlecatRequestOptions,
} from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";

const summaryFields = {
  id: Schema.String,
  owner: Schema.String,
  author: Schema.String,
  title: Schema.String,
  updatedAt: Schema.String,
  messageCount: Schema.Int,
  indexing: Schema.Boolean,
  status: Schema.Literals(["working", "needs-you", "idle"]),
  mine: Schema.Boolean,
  following: Schema.Boolean,
  version: Schema.Int,
  offeredTo: Schema.NullOr(Schema.String),
  canRevoke: Schema.Boolean,
  detached: Schema.optionalKey(Schema.Boolean),
};
const Summary = Schema.Union([
  Schema.Struct({
    ...summaryFields,
    source: Schema.Literals(["archive", "panther"]),
    tool: Schema.String,
  }),
  Schema.Struct({
    ...summaryFields,
    source: Schema.Literal("thread"),
    tool: Schema.Literal("panther"),
    completed: Schema.Boolean,
    settled: Schema.optionalKey(Schema.Boolean),
    archiveVersion: Schema.optionalKey(Schema.Int),
    historyVersion: Schema.optionalKey(Schema.Int),
    readyOutputs: Schema.optionalKey(Schema.Array(VisualId)),
    visualRevision: Schema.optionalKey(Schema.String),
    nativeRead: Schema.optionalKey(Schema.Boolean),
    stale: Schema.optionalKey(Schema.Boolean),
    outcome: Schema.optionalKey(Schema.Literals(["interrupted", "cancelled", "failed"])),
    omitted: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    environmentId: Schema.optionalKey(Schema.String),
    threadId: Schema.optionalKey(Schema.String),
  }),
]);
export type TeamSession = typeof Summary.Type;

const Message = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  timestamp: Schema.NullOr(Schema.String),
  truncated: Schema.Boolean,
  author: Schema.optionalKey(Schema.String),
  view: Schema.optionalKey(MessageView),
});
export type SessionMessage = typeof Message.Type;

const SearchResult = Schema.Struct({
  sessions: Schema.Array(Summary),
  nextCursor: Schema.NullOr(Schema.Int),
  total: Schema.Int,
  owners: Schema.Array(Schema.String),
  viewer: Schema.String,
});
export type SessionSearchResult = typeof SearchResult.Type;

const ReadResult = Schema.Struct({
  session: Summary,
  messages: Schema.Array(Message),
  nextCursor: Schema.NullOr(Schema.Int),
  checkpoint: Schema.NullOr(Schema.String),
  viewer: Schema.String,
});
export type ReadSessionResult = typeof ReadResult.Type;

const CurrentResult = Schema.Struct({
  viewer: Schema.String,
  session: Schema.NullOr(Summary),
  checkpoint: Schema.NullOr(Schema.String),
});
const Changed = Schema.Struct({ session: Summary });
const Accepted = Schema.Struct({
  session: Summary,
  viewer: Schema.String,
  checkpoint: Schema.String,
});
const Ok = Schema.Struct({ ok: Schema.Literal(true) });

export const MAX_CHECKPOINT = 8_000;
export const MAX_TITLE = 160;
export const MAX_QUERY = 240;

export function sessionSource(id: string) {
  if (/^thread:[a-f0-9]{32}$/.test(id)) return "thread";
  if (/^panther:[a-f0-9]{32}$/.test(id)) return "panther";
  if (/^archive:[a-f0-9]{64}$/.test(id)) return "archive";
  return null;
}

function invalidSession() {
  return new Error("Panther couldn’t verify the team session. Refresh and try again.");
}

function verifySession(
  session: TeamSession,
  source: TeamSession["source"],
  id?: string,
  viewer?: string,
) {
  if (
    session.source !== source ||
    sessionSource(session.id) !== source ||
    (id !== undefined && session.id !== id) ||
    (session.source === "thread" &&
      ((session.mine && session.author !== viewer) ||
        (!session.mine && (session.environmentId !== undefined || session.threadId !== undefined))))
  ) {
    throw invalidSession();
  }
}

// Decode to a new allowlisted value. A schema error may include rejected transcript data.
async function post<A>(
  operation: string,
  body: unknown,
  schema: Schema.Codec<A>,
  options?: {
    readonly read: true;
    readonly signal: AbortSignal | undefined;
    readonly priority?: TitlecatRequestOptions["priority"];
  },
) {
  const controller = new AbortController();
  const unsubscribe = onTitlecatSessionReset(() => controller.abort());
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(45_000),
    ...(options?.signal ? [options.signal] : []),
  ]);
  try {
    const path =
      operation === "read" && isChromeSidePanel()
        ? chromeItemSessionPath
        : `/api/sessions/${operation}`;
    const result = await requestTitlecat<unknown>(path, {
      method: "POST",
      body,
      read: options?.read ?? false,
      signal,
      ...(options?.priority ? { priority: options.priority } : {}),
    });
    signal.throwIfAborted();
    return Option.getOrThrowWith(Schema.decodeUnknownOption(schema)(result), invalidSession);
  } finally {
    unsubscribe();
  }
}

export interface SessionSearch {
  readonly source: TeamSession["source"];
  readonly query?: string;
  readonly owner?: string;
  readonly tool?: "claude" | "codex" | "cursor";
  readonly following?: boolean;
  readonly live?: boolean;
  readonly mine?: boolean;
  readonly handovers?: boolean;
  readonly cursor?: number;
  readonly limit?: number;
}

export async function listTeamSessions(
  input: SessionSearch,
  signal?: AbortSignal,
  priority?: TitlecatRequestOptions["priority"],
) {
  const result = await post("search", input, SearchResult, { read: true, signal, priority });
  for (const session of result.sessions)
    verifySession(session, input.source, undefined, result.viewer);
  return result;
}

export type SessionCursor = number | "latest" | { readonly endingAt: number | "latest" };

export async function readTeamSession(id: string, cursor: SessionCursor, signal?: AbortSignal) {
  const source = sessionSource(id);
  if (!source || (typeof cursor !== "number" && source === "panther")) throw invalidSession();
  const page =
    typeof cursor === "number" ? { cursor } : cursor === "latest" ? { latest: true } : cursor;
  const result = await post("read", { id, ...page, limit: 20 }, ReadResult, { read: true, signal });
  verifySession(result.session, source, id, result.viewer);
  return result;
}

export function ownedTeamThreadRef(session: TeamSession): ScopedThreadRef | null {
  return session.source === "thread" && session.mine && session.environmentId && session.threadId
    ? scopeThreadRef(EnvironmentId.make(session.environmentId), ThreadId.make(session.threadId))
    : null;
}

export async function readOwnedTeamThreadRef(id: string, signal: AbortSignal) {
  return ownedTeamThreadRef((await readTeamSession(id, "latest", signal)).session);
}

export async function currentTeamSession(threadRef: ScopedThreadRef, signal: AbortSignal) {
  const { environmentId, threadId } = threadRef;
  const result = await post("current", { environmentId, threadId }, CurrentResult, {
    read: true,
    signal,
  });
  if (result.session) verifySession(result.session, "panther");
  return result;
}

export function followTeamSession(session: TeamSession) {
  return post("follow", { id: session.id, following: !session.following }, Ok);
}

const checkpointListeners = new Set<(id: string | null) => void>();

export function onCheckpointChange(listener: (id: string | null) => void) {
  checkpointListeners.add(listener);
  return () => checkpointListeners.delete(listener);
}

async function changeCheckpoint<A>(
  operation: "share" | "handover" | "update" | "takeover" | "revoke",
  body: Readonly<Record<string, unknown>>,
  schema: Schema.Codec<A>,
) {
  const epoch = titlecatSessionEpoch();
  try {
    return await post(operation, body, schema);
  } finally {
    // A lost response can still mean the share changed. Recheck access, never replay the write.
    if (epoch === titlecatSessionEpoch()) {
      const id = typeof body.id === "string" ? body.id : null;
      for (const listener of checkpointListeners) listener(id);
    }
  }
}

export type CheckpointTarget =
  | {
      readonly threadRef: ScopedThreadRef | null;
      readonly title: string;
      readonly requestId: string;
    }
  | { readonly session: TeamSession };

export function sensitiveCheckpoint(title: string, checkpoint: string) {
  return (
    isPrivateMarker(title) ||
    isPrivateMarker(checkpoint) ||
    containsLikelySecret(title) ||
    containsLikelySecret(checkpoint)
  );
}

export async function publishCheckpoint(
  target: CheckpointTarget,
  input: {
    readonly checkpoint: string;
    readonly offerTo: string | null;
    readonly reviewed: boolean;
  },
) {
  const fields = {
    checkpoint: input.checkpoint.trim(),
    offerTo: input.offerTo,
    reviewed: input.reviewed,
  };
  const title = "session" in target ? target.session.title : target.title.trim();
  if (
    !input.reviewed ||
    !fields.checkpoint ||
    fields.checkpoint.length > MAX_CHECKPOINT ||
    !title ||
    title.length > MAX_TITLE ||
    sensitiveCheckpoint(title, fields.checkpoint)
  ) {
    throw invalidSession();
  }
  if ("session" in target) {
    const { id, version, mine } = target.session;
    verifySession(target.session, "panther");
    if (!mine) throw invalidSession();
    const result = await changeCheckpoint("update", { id, version, ...fields }, Changed);
    verifySession(result.session, "panther", id);
    return result.session;
  }
  const { threadRef } = target;
  if (!threadRef && !input.offerTo?.trim()) throw invalidSession();
  const result = await changeCheckpoint(
    threadRef ? "share" : "handover",
    {
      ...(threadRef
        ? { environmentId: threadRef.environmentId, threadId: threadRef.threadId }
        : {}),
      title,
      requestId: target.requestId,
      ...fields,
    },
    Changed,
  );
  verifySession(result.session, "panther");
  return result.session;
}

function addressedOffer(session: TeamSession, viewer: string) {
  verifySession(session, "panther");
  if (session.mine || !viewer || session.offeredTo !== viewer) throw invalidSession();
  return { id: session.id, version: session.version };
}

export async function declineHandover(session: TeamSession, viewer: string) {
  return post("decline", addressedOffer(session, viewer), Ok);
}

export async function acceptHandover(session: TeamSession, viewer: string) {
  const result = await changeCheckpoint("takeover", addressedOffer(session, viewer), Accepted);
  verifySession(result.session, "panther", session.id);
  if (!result.session.mine || result.session.owner !== viewer || result.viewer !== viewer) {
    throw invalidSession();
  }
  return result;
}

export async function revokeTeamSession(session: TeamSession) {
  verifySession(session, "panther");
  if (!session.canRevoke) throw invalidSession();
  return changeCheckpoint("revoke", { id: session.id, version: session.version }, Ok);
}

export function sessionActionError(error: unknown) {
  switch (titlecatErrorCode(error)) {
    case "conflict":
      return "This session changed. Refresh and review the latest checkpoint before trying again.";
    case "sensitive_text":
      return "Remove credentials or private content before sharing.";
    case "private_session":
      return "This thread is private.";
    case "unavailable":
      return "This session is unavailable or you no longer have access.";
  }
  const status = titlecatErrorStatus(error);
  if (status === 400 || status === 403 || status === 404) {
    return "Check the recipient and refresh the session. Access or ownership may have changed.";
  }
  if (status === 401) return "Sign in with TitleCat and try again.";
  return "Couldn’t confirm the change. Check your connection and refresh before retrying.";
}

export const MAX_QUESTION = 1_000;
export const MAX_ANSWER = 2_000;
const questionFields = {
  id: Schema.String,
  sessionId: Schema.String,
  sessionVersion: Schema.Int,
  title: Schema.String,
  asker: Schema.String,
  owner: Schema.String,
  status: Schema.Literals(["open", "answered", "declined", "cancelled"]),
  unread: Schema.Boolean,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  version: Schema.Int,
};
const QuestionSummary = Schema.Struct(questionFields);
export type TeamQuestionSummary = typeof QuestionSummary.Type;
const Question = Schema.Struct({
  ...questionFields,
  question: Schema.String,
  answer: Schema.NullOr(Schema.String),
});
export type TeamQuestion = typeof Question.Type;
const questionPage = {
  viewer: Schema.String,
  total: Schema.Int,
  nextCursor: Schema.NullOr(Schema.Int),
};
const Inbox = Schema.Struct({ ...questionPage, questions: Schema.Array(QuestionSummary) });
const Questions = Schema.Struct({ ...questionPage, questions: Schema.Array(Question) });
const Asked = Schema.Struct({ question: Question });
const isQuestionId = (id: string) => /^question:[0-9a-f]{32}$/.test(id);

function verifyParticipants(item: TeamQuestionSummary, viewer: string, session?: TeamSession) {
  if (
    !isQuestionId(item.id) ||
    sessionSource(item.sessionId) !== "panther" ||
    !viewer ||
    item.asker === item.owner ||
    (viewer !== item.asker && viewer !== item.owner) ||
    (session && (item.sessionId !== session.id || item.owner !== session.owner)) ||
    (item.status === "cancelled" && item.asker !== viewer)
  )
    throw invalidSession();
}

/** The Home inbox can request metadata only. Read private text on an explicit session open. */
export async function listTeamQuestions(
  { cursor = 0, limit = 5 }: { readonly cursor?: number; readonly limit?: number } = {},
  signal?: AbortSignal,
  priority?: TitlecatRequestOptions["priority"],
) {
  const page = await post("questions", { cursor, limit }, Inbox, { read: true, signal, priority });
  for (const item of page.questions) {
    verifyParticipants(item, page.viewer);
    const incoming = item.owner === page.viewer && item.status === "open";
    const result =
      item.asker === page.viewer &&
      item.unread &&
      (item.status === "answered" || item.status === "declined");
    if (!incoming && !result) throw invalidSession();
  }
  return page;
}

export async function readTeamQuestions(
  session: TeamSession,
  viewer: string,
  questionId: string | null,
  cursor: number,
  signal: AbortSignal,
) {
  verifySession(session, "panther");
  if (questionId !== null && !isQuestionId(questionId)) throw invalidSession();
  const page = await post(
    "questions",
    {
      id: session.id,
      ...(questionId ? { questionId } : {}),
      cursor,
      limit: 5,
    },
    Questions,
    { read: true, signal },
  );
  if (page.viewer !== viewer) throw invalidSession();
  for (const item of page.questions) {
    verifyParticipants(item, viewer, session);
    if (questionId && item.id !== questionId) throw invalidSession();
  }
  return page;
}

function reviewedNote(text: string, reviewed: boolean, limit: number) {
  const body = text.trim();
  if (!reviewed || !body || body.length > limit || sensitiveCheckpoint("", body))
    throw invalidSession();
  return body;
}

export async function askSessionOwner(
  session: TeamSession,
  viewer: string,
  input: { readonly requestId: string; readonly question: string; readonly reviewed: boolean },
) {
  verifySession(session, "panther");
  if (!viewer || session.mine || viewer === session.owner) throw invalidSession();
  const result = await post(
    "ask",
    {
      id: session.id,
      version: session.version,
      requestId: input.requestId,
      question: reviewedNote(input.question, input.reviewed, MAX_QUESTION),
      reviewed: true,
    },
    Asked,
  );
  verifyParticipants(result.question, viewer, session);
  return result.question;
}

export type QuestionResponse =
  | { readonly action: "reply"; readonly answer: string; readonly reviewed: boolean }
  | { readonly action: "decline" | "cancel" | "acknowledge" };

export async function respondToTeamQuestion(
  question: TeamQuestion,
  viewer: string,
  response: QuestionResponse,
) {
  verifyParticipants(question, viewer);
  const { action } = response;
  const ownerAction = action === "reply" || action === "decline";
  if ((ownerAction ? question.owner : question.asker) !== viewer) throw invalidSession();
  if (action === "acknowledge") {
    if (!question.unread || (question.status !== "answered" && question.status !== "declined"))
      throw invalidSession();
  } else if (question.status !== "open") throw invalidSession();
  return post(
    "respond",
    {
      id: question.id,
      version: question.version,
      action,
      ...(action === "reply"
        ? {
            answer: reviewedNote(response.answer, response.reviewed, MAX_ANSWER),
            reviewed: true,
          }
        : {}),
    },
    Ok,
  );
}
