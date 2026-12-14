import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts";
import * as Option from "effect/Option";

import { isPrivateMarker } from "../capture/capturePrivacy";
import {
  estimateWorkObjectInput,
  readWorkObject,
  WORK_OBJECT_KIND,
  type WorkObject,
} from "../objects/workObject";
import {
  MAX_CHECKPOINT,
  MAX_QUERY,
  MAX_TITLE,
  readTeamSession,
  sensitiveCheckpoint,
  sessionSource,
  type ReadSessionResult,
  type SessionCursor,
  type SessionMessage,
  type SessionSearch,
  type TeamSession,
} from "./teamSessionsApi";

export const archiveTools = { claude: "Claude", codex: "Codex", cursor: "Cursor" };
const handoverHeadings = [
  "Outcome",
  "Evidence",
  "Outstanding work",
  "Actions to verify before retrying",
];
export const handoverTemplate = handoverHeadings.join("\n\n") + "\n";

export function withHandoverTemplate(body: string) {
  return body ? `${body}\n\n${handoverTemplate}` : handoverTemplate;
}

/** Strip the generated headings but preserve any answers and the pre-existing note. */
export function withoutHandoverTemplate(body: string, previous: string) {
  if (body === withHandoverTemplate(previous)) return previous;
  const prefix = previous && body.startsWith(previous + "\n") ? previous : "";
  const lines = body.slice(prefix.length).split("\n");
  let end = lines.length;
  for (const heading of handoverHeadings.toReversed()) {
    const index = lines.lastIndexOf(heading, end - 1);
    if (index >= 0 && end > 0) {
      lines.splice(index, 1);
      end = index;
    }
  }
  const answers = lines.join("\n").trim();
  return prefix && answers ? `${prefix}\n\n${answers}` : prefix || answers;
}
export type SessionSource = "panther" | "archive" | keyof typeof archiveTools;
export const sessionViews = {
  all: "All",
  live: "Live",
  following: "Following",
  mine: "Mine",
  handovers: "Handovers",
};
export type SessionView = keyof typeof sessionViews;
export interface SessionFilters {
  readonly q: string;
  readonly owner: string;
  readonly source: SessionSource;
  readonly view: SessionView;
}

export function parseSessionFilters(params: URLSearchParams): SessionFilters {
  const selected = params.get("source");
  const session = sessionSource(params.get("session") ?? "");
  const source =
    session === "thread" || selected === "panther"
      ? "panther"
      : selected === "archive" ||
          selected === "claude" ||
          selected === "codex" ||
          selected === "cursor"
        ? selected
        : (session ?? "panther");
  const view = params.get("view");
  return {
    source,
    view:
      view === "mine" ||
      view === "following" ||
      (source === "panther" && (view === "live" || view === "handovers"))
        ? view
        : "all",
    owner: view === "mine" ? "" : (params.get("owner") ?? "").trim().slice(0, 200),
    q: (params.get("q") ?? "").trim().slice(0, MAX_QUERY),
  };
}

export function sessionSearch(filters: SessionFilters, cursor: number, limit = 30): SessionSearch {
  const { q, owner, source, view } = filters;
  return {
    source: source === "panther" ? "panther" : "archive",
    ...(source !== "panther" && source !== "archive" ? { tool: source } : {}),
    ...(view === "all" ? {} : { [view]: true }),
    ...(owner ? { owner } : {}),
    ...(q ? { query: q } : {}),
    cursor,
    limit,
  };
}

export function sessionQueries(
  filters: SessionFilters,
  cursor: number,
  threadCursor: number,
  limit = 30,
) {
  const notes = sessionSearch(filters, cursor, limit);
  const threads =
    notes.source === "panther" && !notes.handovers
      ? { ...notes, source: "thread" as const, cursor: threadCursor }
      : null;
  return { notes, threads };
}

export function sourceName(session: TeamSession) {
  if (session.source !== "archive") return "Panther";
  const { tool } = session;
  return tool === "claude" || tool === "codex" || tool === "cursor"
    ? archiveTools[tool]
    : "Archive";
}

export function sessionTitle(session: TeamSession) {
  if (session.source !== "thread" && sensitiveCheckpoint(session.title, ""))
    return `${sourceName(session)} session`;
  return session.title.trim().replace(/\s+/g, " ").slice(0, MAX_TITLE) || "Untitled session";
}

export function canAcceptHandover(session: TeamSession, viewer: string) {
  return session.source === "panther" && !session.mine && !!viewer && session.offeredTo === viewer;
}

export async function readSessionPage(id: string, cursor: SessionCursor, signal?: AbortSignal) {
  const page = await readTeamSession(id, cursor, signal);
  if (page.session.source !== "archive") return page;
  const latestPlausibleTime = Date.now() + 5 * 60_000;
  const privateSession = isPrivateMarker(page.session.title);
  // Keep the turn boundary even when its text cannot be used. An earlier question may be unrelated.
  const messages = page.messages.map((message) =>
    privateSession ||
    isPrivateMarker(message.text) ||
    (message.timestamp !== null && Date.parse(message.timestamp) > latestPlausibleTime)
      ? { ...message, text: "" }
      : message,
  );
  return {
    ...page,
    messages: typeof cursor === "object" ? messages : groupCursorLines(page.session, messages),
  };
}

// Plain Cursor archives were indexed by line. Only join consecutive untimed lines
// from the same speaker, keeping unavailable and shortened entries as boundaries.
export function groupCursorLines(session: TeamSession, messages: ReadonlyArray<SessionMessage>) {
  if (session.source !== "archive" || session.tool !== "cursor") return messages;
  const rows: SessionMessage[] = [];
  for (const message of messages) {
    const last = rows.at(-1);
    if (
      last &&
      last.role === message.role &&
      last.text &&
      message.text &&
      !last.timestamp &&
      !message.timestamp &&
      !last.truncated &&
      !message.truncated &&
      last.text.length + message.text.length < 64000
    ) {
      rows[rows.length - 1] = { ...last, text: last.text + "\n" + message.text };
    } else rows.push(message);
  }
  return rows;
}

// A thread can advance while an earlier page is loading. Only an unchanged historyVersion
// guarantees that the prefix is still shared across appends and status updates.
export function sameTranscriptHistory(previous: ReadSessionResult, page: ReadSessionResult) {
  const { session: before } = previous;
  const { session: now } = page;
  if (before.source === "thread" && now.source === "thread") {
    if (before.historyVersion !== now.historyVersion || before.omitted !== now.omitted)
      return false;
    if (before.historyVersion !== undefined)
      return (
        !!previous.viewer &&
        previous.viewer === page.viewer &&
        before.id === now.id &&
        before.owner === now.owner &&
        before.author === now.author
      );
  }
  return (
    sameDraftSession(previous, page) &&
    before.updatedAt === now.updatedAt &&
    before.messageCount === now.messageCount
  );
}

export function refreshedTranscript(
  previous: ReadSessionResult,
  page: ReadSessionResult,
): ReadSessionResult {
  const { session: before } = previous;
  const { session: now } = page;
  if (
    !sameTranscriptHistory(previous, page) ||
    now.version < before.version ||
    now.messageCount < before.messageCount
  )
    return page;
  if (
    sameDraftSession(previous, page) &&
    before.updatedAt === now.updatedAt &&
    before.messageCount === now.messageCount
  ) {
    const offset = previous.messages.length - page.messages.length;
    return offset >= 0 &&
      page.messages.every((message, index) =>
        sameSessionMessage(message, previous.messages[offset + index]),
      )
      ? { ...previous, session: now }
      : page;
  }
  if (now.version === before.version) return page;
  const start = Number(page.messages[0]?.id);
  const end = Number(previous.messages.at(-1)?.id);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end + 1) return page;
  const earlier = previous.messages.filter((message) => Number(message.id) < start);
  if (!earlier.length) return page;
  return { ...page, messages: [...earlier, ...page.messages], nextCursor: previous.nextCursor };
}

export function sessionExcerpt(message: SessionMessage, limit = MAX_CHECKPOINT) {
  const text = message.text.trim();
  const clipped = text.length > limit;
  const body = clipped ? text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : text;
  return {
    body,
    truncated: message.truncated || clipped,
  };
}

function latestMessages(messages: ReadonlyArray<SessionMessage>) {
  const question = messages.findLast((message) => message.role === "user");
  const last = messages.at(-1);
  const answer = last?.role === "assistant" ? last : undefined;
  return [question, answer].filter((message): message is SessionMessage => !!message?.text.trim());
}

export function latestSessionExchange(messages: ReadonlyArray<SessionMessage>) {
  const selected = latestMessages(messages);
  const labels = selected.map((message) => (message.role === "user" ? "User: " : "Assistant: "));
  let remaining = MAX_CHECKPOINT - labels.join("\n\n").length;
  const excerpts = selected.map((message, index) => {
    const next = selected[index + 1];
    const reserve = next ? Math.min(next.text.trim().length, Math.floor(remaining / 2)) : 0;
    const excerpt = sessionExcerpt(message, remaining - reserve);
    remaining -= excerpt.body.length;
    return { ...excerpt, body: labels[index] + excerpt.body };
  });
  return {
    messages: selected,
    body: excerpts.map((excerpt) => excerpt.body).join("\n\n"),
    truncated: excerpts.some((excerpt) => excerpt.truncated),
  };
}

export function sameLatestExchange(reviewed: ReadSessionResult, current: ReadSessionResult) {
  const before = latestMessages(reviewed.messages);
  const after = latestMessages(current.messages);
  return (
    current.session.indexing === reviewed.session.indexing &&
    current.session.updatedAt === reviewed.session.updatedAt &&
    current.session.messageCount === reviewed.session.messageCount &&
    (reviewed.session.source !== "thread" ||
      (current.session.source === "thread" &&
        current.session.omitted === reviewed.session.omitted &&
        current.session.completed === reviewed.session.completed)) &&
    current.nextCursor === reviewed.nextCursor &&
    before.length === after.length &&
    before.every((item, index) => sameSessionMessage(item, after[index]))
  );
}

export function sameDraftSession(reviewed: ReadSessionResult, current: ReadSessionResult) {
  const { session, viewer } = reviewed;
  return (
    !!viewer &&
    current.viewer === viewer &&
    current.session.id === session.id &&
    current.session.source === session.source &&
    current.session.version === session.version &&
    current.session.title === session.title &&
    current.session.owner === session.owner &&
    current.session.author === session.author &&
    current.session.tool === session.tool
  );
}

function sameSessionMessage(reviewed: SessionMessage, current: SessionMessage | undefined) {
  return (
    current?.id === reviewed.id &&
    current.role === reviewed.role &&
    current.text === reviewed.text &&
    current.author === reviewed.author &&
    current.timestamp === reviewed.timestamp &&
    current.truncated === reviewed.truncated
  );
}

export function sessionContext(session: TeamSession, text: string): WorkObject {
  const body = text.trim();
  if (!body || body.length > MAX_CHECKPOINT || sessionSource(session.id) !== session.source) {
    throw new Error("Review the context before opening your draft.");
  }
  return {
    kind: "team-session",
    id: `team-session:${session.id}`,
    title: sessionTitle(session),
    source:
      session.source === "archive"
        ? `${sourceName(session)} archive excerpt`
        : session.source === "thread"
          ? "Panther thread excerpt"
          : "Panther checkpoint",
    url: `/sessions?${new URLSearchParams({ session: session.id })}`,
    sessionOwner: session.owner,
    fields: [
      { label: "Session owner", value: session.owner },
      ...(session.author !== session.owner
        ? [{ label: "Originally shared by", value: session.author }]
        : []),
    ],
    body,
  };
}

export function estimateFreshTokens(session: TeamSession, text: string) {
  const body = text.trim();
  if (!body || body.length > MAX_CHECKPOINT) return 0;
  return estimateWorkObjectInput(sessionContext(session, body)).tokens ?? 0;
}

// This is only a local pointer. Recheck ownership against the shared session before editing it.
export function handoverSource(
  projection: Pick<ThreadStructure, "thread" | "messages" | "visibleTurnItems">,
  viewer: string,
) {
  const sources = new Set<string>();
  const check = (
    message: Pick<
      OrchestrationV2ConversationMessage,
      "context" | "threadId" | "createdBy" | "senderThreadId" | "linkedSender"
    >,
  ) => {
    if (
      message.threadId !== projection.thread.id ||
      message.createdBy !== "user" ||
      message.senderThreadId ||
      message.linkedSender ||
      message.context?.guest
    )
      return;
    for (const record of message.context?.records ?? []) {
      if (record.kind !== WORK_OBJECT_KIND || !("payload" in record)) continue;
      const item = readWorkObject(record.payload);
      if (Option.isNone(item)) continue;
      const { kind, id, sessionOwner } = item.value;
      if (kind !== "team-session" || sessionOwner !== viewer || !id?.startsWith("team-session:"))
        continue;
      const sessionId = id.slice("team-session:".length);
      if (sessionSource(sessionId) === "panther") sources.add(sessionId);
    }
  };
  for (const message of projection.messages) {
    if (message.role === "user") check(message);
  }
  for (const { item, visibility, sourceThreadId } of projection.visibleTurnItems) {
    if (
      visibility === "local" &&
      sourceThreadId === projection.thread.id &&
      item.type === "user_message"
    )
      check(item);
  }
  return sources.size === 1 ? ([...sources][0] ?? null) : null;
}
