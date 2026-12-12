import type {
  GranolaNoteRow,
  GranolaRead,
  GranolaResponse,
  GranolaUtterance,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const BASE = "https://public-api.granola.ai/v1/";
type ApiRequest = GranolaRead | { readonly type: "verify" };
const NullableText = Schema.optional(Schema.NullOr(Schema.String));
const Person = Schema.Struct({ name: NullableText, email: NullableText });
const Summary = Schema.Struct({
  id: Schema.String,
  title: NullableText,
  created_at: Schema.String,
  meeting_at: NullableText,
  deleted_at: NullableText,
  owner: Person,
  passages: Schema.optional(
    Schema.Array(Schema.Struct({ text: Schema.String, start_time: NullableText })),
  ),
});
const Note = Schema.Struct({
  ...Summary.fields,
  web_url: NullableText,
  attendees: Schema.optional(Schema.Array(Person)),
  calendar_event: Schema.optional(
    Schema.NullOr(Schema.Struct({ scheduled_start_time: NullableText })),
  ),
  summary_text: NullableText,
  summary_markdown: NullableText,
  private_notes_text: NullableText,
  private_notes_markdown: NullableText,
});
const Utterance = Schema.Struct({
  text: Schema.String,
  start_time: NullableText,
  end_time: NullableText,
  speaker: Schema.Struct({
    name: NullableText,
    attribution: NullableText,
    diarization_label: NullableText,
  }),
});
const Pagination = { cursor: NullableText, hasMore: Schema.Boolean };
const Notes = Schema.Struct({
  ...Pagination,
  notes: Schema.Array(Summary),
  completion_status: NullableText,
});
const Collection = Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }));
const Spaces = Schema.Struct({ ...Pagination, spaces: Collection });
const Folders = Schema.Struct({ ...Pagination, folders: Collection });
const Transcript = Schema.Struct({ ...Pagination, transcript: Schema.Array(Utterance) });

const decodeNotes = Schema.decodeUnknownSync(Notes);
const decodeNote = Schema.decodeUnknownSync(Note);
const decodeSpaces = Schema.decodeUnknownSync(Spaces);
const decodeFolders = Schema.decodeUnknownSync(Folders);
const decodeTranscript = Schema.decodeUnknownSync(Transcript);

function row(note: typeof Summary.Type): GranolaNoteRow {
  return {
    id: note.id,
    title: note.title?.trim() || "Untitled meeting",
    owner: note.owner.name?.trim() || note.owner.email || "Unknown owner",
    createdAt: note.created_at,
    meetingAt: note.meeting_at || note.created_at,
    passages: (note.passages ?? []).map(({ text, start_time }) => ({
      text,
      start: start_time ?? null,
    })),
  };
}

function entry(item: typeof Utterance.Type): GranolaUtterance {
  const { speaker } = item;
  return {
    text: item.text,
    speaker:
      speaker.name?.trim() ||
      speaker.diarization_label?.trim() ||
      (speaker.attribution === "me" ? "Note owner" : "Unidentified speaker"),
    // Phone recordings without timings report the same write time at both ends.
    start: item.start_time === item.end_time ? null : (item.start_time ?? null),
  };
}

function noteUrl(value: string | null | undefined) {
  const url = value ? URL.parse(value) : null;
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return null;
  if (!["notes.granola.ai", "app.granola.ai", "granola.ai", "grano.la"].includes(url.hostname))
    return null;
  return url.origin + url.pathname;
}

function next(page: { hasMore: boolean; cursor?: string | null | undefined }) {
  if (!page.hasMore) return null;
  if (!page.cursor) throw new Error("Missing cursor");
  return page.cursor;
}

function decode(input: ApiRequest, raw: unknown): GranolaResponse {
  switch (input.type) {
    case "verify":
      decodeNotes(raw);
      return { type: "status", connected: true };
    case "notes": {
      const page = decodeNotes(raw);
      return {
        type: "notes",
        notes: page.notes.filter((note) => !note.deleted_at).map(row),
        cursor: next(page),
        incomplete: page.completion_status === "incomplete",
      };
    }
    case "note":
    case "personal": {
      const note = decodeNote(raw);
      if (note.deleted_at || input.id !== note.id) return { type: "error", code: "missing" };
      const personal = note.private_notes_markdown?.trim() || note.private_notes_text?.trim() || "";
      if (input.type === "personal") return { type: "personal", text: personal };
      // Only a deliberate trip to the private tab can send handwritten text across the bridge.
      return {
        type: "note",
        note: {
          ...row(note),
          meetingAt: note.calendar_event?.scheduled_start_time || note.created_at,
          url: noteUrl(note.web_url),
          summary: note.summary_markdown?.trim() || note.summary_text?.trim() || "",
          attendees: (note.attendees ?? []).map(({ name, email }) => ({
            name: name ?? null,
            email: email ?? null,
          })),
          hasPersonalNotes: !!personal,
        },
      };
    }
    case "transcript": {
      const page = decodeTranscript(raw);
      return { type: "transcript", items: page.transcript.map(entry), cursor: next(page) };
    }
    case "folders":
    case "spaces": {
      const page = input.type === "folders" ? decodeFolders(raw) : decodeSpaces(raw);
      return {
        type: "collection",
        items: "folders" in page ? page.folders : page.spaces,
        cursor: next(page),
      };
    }
  }
}

function request(input: ApiRequest) {
  const params = new URLSearchParams({ page_size: "30" });
  if ("cursor" in input && input.cursor) params.set("cursor", input.cursor);
  switch (input.type) {
    case "verify":
      return { path: "notes?page_size=1" };
    case "notes": {
      if (input.search || input.participant || input.after || input.before || input.transcripts) {
        return {
          path: input.transcripts ? "notes/transcripts/search" : "notes/search",
          body: JSON.stringify(
            input.cursor
              ? { cursor: input.cursor }
              : {
                  keywords: input.search ? [input.search] : undefined,
                  participant: input.participant,
                  from_date: input.after,
                  to_date: input.before,
                  folder_id: input.transcripts ? undefined : input.folderId,
                  space_id: input.transcripts ? undefined : input.spaceId,
                  note_ids: input.transcripts && input.within ? [input.within] : undefined,
                  page_size: 30,
                },
          ),
        };
      }
      if (input.folderId) params.set("folder_id", input.folderId);
      if (input.spaceId) params.set("space_id", input.spaceId);
      return { path: `notes?${params}` };
    }
    case "folders":
    case "spaces":
      return { path: `${input.type}?${params}` };
    case "personal":
    case "note":
      return { path: `notes/${encodeURIComponent(input.id)}` };
    case "transcript":
      params.set("page_size", "100");
      if (input.from && !input.cursor) params.set("from_time", input.from);
      return { path: `notes/${encodeURIComponent(input.id)}/transcript?${params}` };
  }
}

export async function fetchGranola(
  key: string,
  input: ApiRequest,
  send = fetch,
): Promise<GranolaResponse> {
  if (input.type === "notes" && input.transcripts && !input.cursor && !input.search?.trim()) {
    return { type: "error", code: "invalid" };
  }
  try {
    const { path, body } = request(input);
    const response = await send(BASE + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${key}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body } : {}),
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      switch (response.status) {
        case 400:
          return { type: "error", code: "cursor" in input && input.cursor ? "expired" : "invalid" };
        case 401:
          return { type: "error", code: "key" };
        case 403:
          return { type: "error", code: "denied" };
        case 404:
          return { type: "error", code: "missing" };
        case 429:
          return { type: "error", code: "rate-limit" };
        default:
          return { type: "error", code: "unavailable" };
      }
    }
    return decode(input, await response.json());
  } catch {
    // Transport, JSON and schema errors can contain credentials or private content.
    return { type: "error", code: "unavailable" };
  }
}
