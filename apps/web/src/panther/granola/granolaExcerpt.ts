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

export function fullTranscript(note: GranolaNote, items: ReadonlyArray<GranolaUtterance>) {
  const body = items
    .map((item) => {
      const time = item.start ? ` [${item.start}]` : "";
      return `${speakerName(note, item)}${time}\n${item.text}`;
    })
    .join("\n\n");
  return workObject({
    kind: "granola-note",
    ref: null,
    title: "Full transcript",
    body,
    details: {
      complete: true,
      source: "Granola transcript",
      at: items[0]?.start || note.meetingAt,
      fields: [...meetingFields(note), { label: "Passages", value: String(items.length) }],
      ...(note.url ? { link: note.url } : {}),
    },
  });
}
