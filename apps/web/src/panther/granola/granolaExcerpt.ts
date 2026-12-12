import type { GranolaNote, GranolaUtterance } from "@t3tools/contracts";

import { workObject } from "../objects/workObject";

export function speakerName(note: GranolaNote, item: GranolaUtterance) {
  return item.speaker === "Note owner" ? note.owner : item.speaker;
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
  // Only an opaque chip label belongs in prompt text. Never create a shared ItemRef.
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
        { label: "Meeting", value: note.title },
        { label: "Date", value: note.meetingAt },
        ...(full ? [{ label: "Passages", value: String(excerpt.selected.length) }] : []),
      ],
      ...(note.url ? { link: note.url } : {}),
    },
  });
}
