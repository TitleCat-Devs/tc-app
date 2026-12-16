import { PANTHER_WORK_ITEM_KIND, type ComposerContextRecord } from "@t3tools/contracts";
import {
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { titlecatCommitmentLabel } from "@t3tools/shared/panther/workItemReferences";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  activityItem,
  isEmailItemId,
  itemKindNoun,
  MAX_EMAIL_IDS,
  type ItemKind,
  type ItemRef,
} from "../links/itemRef";

// The message retains the item for the chip and on-demand reads. The model gets a reference.

export const WORK_OBJECT_KIND = PANTHER_WORK_ITEM_KIND;

// Issues can inherit narrower permissions from a team, mailbox or support case.
export function isPrivateWorkItem(item: {
  readonly kind: string;
  readonly staffWide?: boolean | undefined;
}) {
  if (item.kind === "crm-issue") return item.staffWide !== true;
  return item.kind !== "crm-company" && item.kind !== "crm-person";
}

/** The session's instructions for the agent; it rides on the message but shows nothing. */
export const SESSION_NOTE_KIND = "panther-session";

const WorkObjectEntry = Schema.Struct({
  author: Schema.String,
  avatarUrl: Schema.optional(Schema.String),
  at: Schema.optional(Schema.String),
  body: Schema.String,
});
export type WorkObjectEntry = typeof WorkObjectEntry.Type;

const WorkObjectField = Schema.Struct({ label: Schema.String, value: Schema.String });
export type WorkObjectField = typeof WorkObjectField.Type;

/** What a session carries of one work item: enough to show it and for the agent to work on it. */
export const WorkObject = Schema.Struct({
  kind: Schema.String,
  staffWide: Schema.optional(Schema.Boolean),
  sessionOwner: Schema.optional(Schema.String),
  /** A whole source. Send it inline or as a text attachment, never as a clipped preview. */
  complete: Schema.optional(Schema.Boolean),
  title: Schema.String,
  /** Where it lives, such as "#agent-questions" or "Email". */
  source: Schema.String,
  /** The shared item id, such as `slack:C123:1700000000.000100`; absent when Panther can't name it. */
  id: Schema.optional(Schema.String),
  /** A selected Gmail file. Its bytes stay in the encrypted draft until a file upload is prepared. */
  mailFile: Schema.optional(
    Schema.Struct({
      mimeType: Schema.String,
      data: Schema.optional(Schema.String),
    }),
  ),
  /** Other delivered messages in this selection. The primary ID stays on the chip. */
  emailIds: Schema.optional(Schema.Array(Schema.String)),
  /** The item's in-app path or http(s) page, as its `ItemRef` has it. */
  url: Schema.optional(Schema.String),
  /** A link to the item in its own app, such as a Slack permalink. */
  link: Schema.optional(Schema.String),
  author: Schema.optional(Schema.String),
  avatarUrl: Schema.optional(Schema.String),
  /** ISO time it was written or happens. */
  at: Schema.optional(Schema.String),
  /** Facts shown as a grid, such as When, Status or Assignee. */
  fields: Schema.optional(Schema.Array(WorkObjectField)),
  body: Schema.String,
  /** The rest of its thread, oldest first. */
  thread: Schema.optional(Schema.Array(WorkObjectEntry)),
  /** Other work items it names, by item id, so the agent can link or look them up; not shown. */
  related: Schema.optional(
    Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
  ),
});
export type WorkObject = typeof WorkObject.Type;

export function chipTitle(object: WorkObject) {
  if (object.kind === "titlecat-record" && !object.body && object.fields?.length) {
    const fields =
      object.fields.length === 1
        ? object.fields[0]!.label
        : String(object.fields.length) + " fields";
    return object.title + " · " + fields;
  }
  const meeting =
    object.kind === "granola-note" && object.fields?.find((field) => field.label === "Meeting");
  return meeting ? `${object.title} · ${meeting.value}` : object.title;
}

const decodeWorkObject = Schema.decodeUnknownOption(WorkObject);

export function readWorkObject(value: unknown) {
  return Option.map(decodeWorkObject(value), (object) => {
    const title = object.kind === "titlecat-record" && titlecatCommitmentLabel(object.id);
    return title && title !== object.title ? { ...object, title } : object;
  });
}

/** The parts of an object beyond its kind, title and body, as a loader knows them. */
type WorkObjectDetails = Partial<Omit<WorkObject, "kind" | "title" | "body" | "id" | "url">>;

export function workObject(input: {
  readonly kind: ItemKind;
  readonly title: string;
  readonly ref: ItemRef | null;
  readonly body: string;
  readonly details?: WorkObjectDetails | undefined;
}): WorkObject {
  const { ref, details = {} } = input;
  return {
    source: capitalize(itemKindNoun(input.kind)),
    ...withoutUndefined(details),
    kind: input.kind,
    title: input.title,
    ...(ref ? { id: ref.id } : {}),
    ...(ref?.url ? { url: ref.url } : {}),
    body: input.body,
  };
}

/** The ref an object stands for, so its chip can open the item. */
export function workObjectRef(object: WorkObject): ItemRef | null {
  if (object.id === undefined) return null;
  return {
    id: object.id,
    kind: object.kind,
    ...(object.staffWide === true ? { staffWide: true } : {}),
    title: object.title,
    ...(object.url ? { url: object.url } : {}),
  };
}

export function workObjectRefs(object: WorkObject): ItemRef[] {
  const ref = workObjectRef(object);
  if (!ref) return [];
  if (ref.kind !== "email") return [ref];
  const item = activityItem(ref);
  if (!item || !isEmailItemId(item.id)) return [];
  const ids = new Set([ref.id]);
  for (const id of object.emailIds ?? []) {
    if (ids.size >= MAX_EMAIL_IDS) break;
    if (isEmailItemId(id)) ids.add(id);
  }
  return [...ids].map((id) => ({ ...item, id }));
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function withoutUndefined<A extends object>(value: A): A {
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, entry]) =>
        entry !== undefined && entry !== "" && !(Array.isArray(entry) && entry.length === 0),
    ),
  ) as A;
}

// A context record holds at most 64,000 characters of JSON; the rest of the message needs room.
export const RECORD_MAX_CHARS = 60_000;
const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;

/** Keep the newest replies that fit alongside the item. Bound metadata and escaped JSON as well as text. */
export function fitWorkObject(object: WorkObject, max: number): WorkObject {
  const size = (candidate: unknown) => JSON.stringify(candidate).length;
  if (size(object) <= max) return object;
  const { thread = [], ...base } = object;
  let fitted: WorkObject = { ...base, body: "" };
  if (size(fitted) > max / 2) {
    fitted = {
      kind: clip(object.kind, 40),
      ...(object.staffWide === true ? { staffWide: true } : {}),
      source: clip(object.source, 80),
      title: clip(object.title, 160),
      ...(object.id && object.id.length <= 300 ? { id: object.id } : {}),
      body: "",
    };
  }
  const charsLeft = max - size(fitted);
  const capacity = thread.length ? Math.min(charsLeft, Math.floor(max * 0.6)) : charsLeft;
  let end = Math.min(object.body.length, capacity);
  let body = clip(object.body, end);
  if (size(body) - 2 > capacity) {
    let start = 0;
    while (start < end) {
      const midpoint = Math.ceil((start + end) / 2);
      if (size(clip(object.body, midpoint)) - 2 > capacity) end = midpoint - 1;
      else start = midpoint;
    }
    body = clip(object.body, end);
  }
  fitted = { ...fitted, body };
  if (!thread.length) return fitted;
  let remaining = max - size({ ...fitted, thread: [] });
  let first = thread.length;
  while (first > 0) {
    remaining -= size(thread[first - 1]) + (first === thread.length ? 0 : 1);
    if (remaining < 0) break;
    first -= 1;
  }
  return first === thread.length ? fitted : { ...fitted, thread: thread.slice(first) };
}

export function workObjectPayload(object: WorkObject, max = RECORD_MAX_CHARS) {
  const sensitive =
    isPrivateWorkItem(object) || JSON.stringify(object).toLowerCase().includes("[private]");
  return sensitive
    ? { ...fitWorkObject(object, max - 32), archive: "[private]" }
    : fitWorkObject(object, max);
}

export function workObjectRecord(object: WorkObject): ComposerContextRecord {
  // A second excerpt of the same item must never replace a different draft's evidence.
  return recordWithId(object, crypto.getRandomValues(new Uint32Array(4)).join("_"));
}

function recordWithId(object: WorkObject, id: string): ComposerContextRecord {
  return {
    version: 1,
    kind: WORK_OBJECT_KIND,
    contextId: toKindScopedComposerContextId(WORK_OBJECT_KIND, id),
    label: sanitizeComposerContextLabel(capitalize(itemKindNoun(object.kind)), WORK_OBJECT_KIND),
    // Complete drafts can exceed the wire budget. The send path moves them to real files.
    payload: object.complete ? { ...object, archive: "[private]" } : workObjectPayload(object),
  };
}

/** Estimate the tokens for opening the stored content. */
export function estimateWorkObjectInput(object: WorkObject) {
  const size = (object.thread ?? []).reduce(
    (n, entry) => n + entry.body.length,
    object.body.length,
  );
  if (object.complete && size > RECORD_MAX_CHARS) return { file: true, size } as const;
  const text = JSON.stringify(object.complete ? object : workObjectPayload(object));
  if (text.length > RECORD_MAX_CHARS) return { file: true, size } as const;
  return {
    file: false,
    size,
    tokens: Math.ceil(new TextEncoder().encode(text).byteLength / 3),
  } as const;
}
