import * as Schema from "effect/Schema";

import { EnvironmentId, ThreadId } from "../baseSchemas.ts";
import { UnknownContextRecord } from "../composerContext.ts";

const NoteId = Schema.String.check(Schema.isPattern(/^not_[A-Za-z0-9]{14}$/));
const Cursor = Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_384)));
const Timestamp = Schema.String.check(
  Schema.isMaxLength(40),
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
);
const SearchText = Schema.String.check(Schema.isMaxLength(200));

const GranolaRead = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("notes"),
    cursor: Cursor,
    search: Schema.optionalKey(SearchText),
    transcripts: Schema.optionalKey(Schema.Boolean),
    within: Schema.optionalKey(NoteId),
    participant: Schema.optionalKey(SearchText),
    folderId: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^fol_[A-Za-z0-9]{14}$/))),
    spaceId: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^spa_[A-Za-z0-9]{14}$/))),
    after: Schema.optionalKey(Timestamp),
    before: Schema.optionalKey(Timestamp),
  }),
  Schema.Struct({ type: Schema.Literals(["spaces", "folders"]), cursor: Cursor }),
  Schema.Struct({ type: Schema.Literals(["note", "personal"]), id: NoteId }),
  Schema.Struct({
    type: Schema.Literal("transcript"),
    id: NoteId,
    cursor: Cursor,
    from: Schema.optionalKey(Timestamp),
  }),
]);
export type GranolaRead = typeof GranolaRead.Type;

export const GranolaRequest = Schema.Struct({
  token: Schema.String.check(Schema.isPattern(/^[!-~]{1,16384}$/)),
  operation: Schema.Union([
    Schema.Struct({ type: Schema.Literal("status") }),
    Schema.Struct({ type: Schema.Literal("disconnect") }),
    Schema.Struct({
      type: Schema.Literal("connect"),
      key: Schema.String.check(Schema.isMaxLength(1024), Schema.isPattern(/^grn_\S+$/)),
    }),
    GranolaRead,
  ]),
});
export type GranolaRequest = typeof GranolaRequest.Type;

// Only the desktop and its embedded server exchange these. A tool cursor is local to a sent
// reference and never contains a Granola API cursor.
const PageId = Schema.String.check(Schema.isUUID());
export const GranolaAgentInput = Schema.Struct({
  noteId: Schema.String.check(Schema.isPattern(/^(?:granola:)?not_[A-Za-z0-9]{14}$/)),
  part: Schema.Literals(["summary", "transcript"]),
  cursor: Schema.optionalKey(PageId),
});
export type GranolaAgentInput = typeof GranolaAgentInput.Type;

const isMeeting = Schema.is(
  Schema.Struct({
    kind: Schema.Literal("granola-note"),
    id: Schema.String,
    url: Schema.String,
    body: Schema.Literal(""),
    archive: Schema.Literal("[private]"),
  }),
);
const isNoteId = Schema.is(NoteId);
export function granolaReferenceId(record: UnknownContextRecord) {
  if (record.kind !== "panther-item" || !isMeeting(record.payload)) return null;
  const noteId = record.payload.id.slice("granola:".length);
  return record.payload.id.startsWith("granola:") &&
    isNoteId(noteId) &&
    record.payload.url === `/granola?note=${noteId}`
    ? noteId
    : null;
}

export const GranolaAgentRead = Schema.Struct({
  type: Schema.Literal("granolaRead"),
  requestId: PageId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  record: UnknownContextRecord,
  input: GranolaAgentInput,
});
export type GranolaAgentRead = typeof GranolaAgentRead.Type;

export const GranolaAgentPage = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(8_000)),
  nextCursor: Schema.NullOr(PageId),
});
export const GranolaAgentResult = Schema.Union([
  GranolaAgentPage,
  Schema.Struct({ error: Schema.Literals(["unavailable", "reattach", "expired", "reconnect"]) }),
]);
export type GranolaAgentResult = typeof GranolaAgentResult.Type;
export const GranolaAgentReply = Schema.Struct({
  type: Schema.Literal("granolaReply"),
  requestId: PageId,
  result: GranolaAgentResult,
});
export type GranolaAgentReply = typeof GranolaAgentReply.Type;

export interface GranolaNoteRow {
  readonly id: string;
  readonly title: string;
  readonly owner: string;
  readonly createdAt: string;
  readonly meetingAt: string;
  readonly passages: ReadonlyArray<{ text: string; start: string | null }>;
}

export interface GranolaNote extends GranolaNoteRow {
  readonly url: string | null;
  readonly summary: string;
  readonly attendees: ReadonlyArray<{ name: string | null; email: string | null }>;
  readonly hasPersonalNotes: boolean;
}

export interface GranolaUtterance {
  readonly text: string;
  readonly speaker: string;
  readonly start: string | null;
}

export type GranolaErrorCode =
  | "session"
  | "storage"
  | "disconnected"
  | "key"
  | "denied"
  | "missing"
  | "rate-limit"
  | "invalid"
  | "expired"
  | "unavailable";

export type GranolaResponse =
  | { type: "error"; code: GranolaErrorCode }
  | { type: "status"; connected: boolean }
  | {
      type: "notes";
      notes: ReadonlyArray<GranolaNoteRow>;
      cursor: string | null;
      incomplete: boolean;
    }
  | {
      type: "collection";
      items: ReadonlyArray<{ id: string; name: string }>;
      cursor: string | null;
    }
  | { type: "note"; note: GranolaNote }
  | { type: "personal"; text: string }
  | { type: "transcript"; items: ReadonlyArray<GranolaUtterance>; cursor: string | null };
