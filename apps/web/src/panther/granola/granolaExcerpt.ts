import type { GranolaNote, GranolaUtterance } from "@t3tools/contracts";

import { workObject } from "../objects/workObject";

export function speakerName(note: GranolaNote, item: GranolaUtterance) {
  return item.speaker === "Note owner" ? note.owner : item.speaker;
}

type MeetingInfo = Pick<GranolaNote, "id" | "title" | "meetingAt">;

function meetingFields(note: MeetingInfo) {
  return [
    { label: "Meeting", value: note.title },
    { label: "Date", value: note.meetingAt },
  ];
}

export function granolaReference(note: MeetingInfo) {
  return workObject({
    kind: "granola-note",
    // Keep this path on the protected chip. Granola meetings never become shared activity links.
    ref: {
      kind: "granola-note",
      id: `granola:${note.id}`,
      title: note.title,
      url: `/granola?${new URLSearchParams({ note: note.id })}`,
    },
    title: "Meeting reference",
    body: "",
    details: { source: "Granola", at: note.meetingAt, fields: meetingFields(note) },
  });
}

type Excerpt =
  | { type: "summary"; selection?: string }
  | { type: "transcript"; full?: boolean; selected: ReadonlyArray<GranolaUtterance> };

export function granolaExcerpt(note: GranolaNote, excerpt: Excerpt) {
  const transcript = excerpt.type === "transcript";
  const full = transcript && excerpt.full;
  const start = transcript ? excerpt.selected[0]?.start : null;
  const body = transcript
    ? excerpt.selected
        .map((item) => {
          const time = item.start ? ` [${item.start}]` : "";
          return `${speakerName(note, item)}${time}\n${item.text}`;
        })
        .join("\n\n")
    : excerpt.selection || note.summary;
  return workObject({
    kind: "granola-note",
    ref: null,
    title: full
      ? "Full transcript"
      : transcript || excerpt.selection
        ? "Granola excerpt"
        : "Granola summary",
    body,
    details: {
      complete: true,
      source: transcript ? "Granola transcript" : "Granola summary",
      at: start || note.meetingAt,
      fields: [
        ...meetingFields(note),
        ...(full ? [{ label: "Passages", value: String(excerpt.selected.length) }] : []),
      ],
      ...(note.url ? { link: note.url } : {}),
    },
  });
}
