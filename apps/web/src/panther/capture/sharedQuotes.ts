import type { AssistantCitation } from "@t3tools/contracts";
import {
  findAssistantCitationText,
  parseAssistantCitationHref,
} from "@t3tools/shared/assistantCitations";
import { searchableMessageSegments } from "@t3tools/shared/threadFindText";

import { publicTranscriptText } from "./publicTranscriptText";

const rawCitation =
  /!?\[[^\]\r\n]*\]\(<?(t3-citation:\/\/[^\s)>]+)>?\)|<?(t3-citation:\/\/[^\s)>]+)>?/gi;
const noAttachments: ReadonlySet<string> = new Set();

function plainMarkdown(text: string) {
  return publicTranscriptText(text, noAttachments).replace(/[\\`*_[\]{}()#+.!|~<>-]/g, "\\$&");
}

function render(citation: AssistantCitation | null, source?: string | null) {
  const segments = source
    ? searchableMessageSegments({ role: "assistant", text: source, streaming: false })?.join(" ")
    : "";
  const safeSource = segments && publicTranscriptText(segments, noAttachments);
  const excerpt = citation ? publicTranscriptText(citation.text, noAttachments) : "";
  const quote =
    segments &&
    citation &&
    findAssistantCitationText(segments, citation) &&
    safeSource &&
    safeSource.replace(/\s+/g, " ").includes(excerpt.replace(/\s+/g, " "))
      ? plainMarkdown(excerpt)
      : "";
  const comment = citation?.comment ? plainMarkdown(citation.comment) : "";
  if (!citation) return "";
  return quote
    ? `\n\n${quote
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")}\n\n${comment}`
    : comment || "Quoted an assistant reply";
}

export function scrubUnverifiedQuotes(text: string) {
  return text.replace(rawCitation, (_match, link: string | undefined, bare: string | undefined) =>
    render(parseAssistantCitationHref(link ?? bare ?? "")),
  );
}

export async function publishQuotes(
  text: string,
  source: (citation: AssistantCitation) => Promise<string | null>,
) {
  const matches = [...text.matchAll(rawCitation)];
  if (matches.length === 0) return text;
  const replacements = await Promise.all(
    matches.map(async ([, link, bare]) => {
      const citation = parseAssistantCitationHref(link ?? bare ?? "");
      return render(citation, citation && (await source(citation)));
    }),
  );
  let result = "";
  let cursor = 0;
  for (const [index, match] of matches.entries()) {
    result += text.slice(cursor, match.index) + replacements[index];
    cursor = match.index + match[0].length;
  }
  return result + text.slice(cursor);
}

export function parseSharedPacket(text: string): unknown {
  return JSON.parse(text, (key, value: unknown) => {
    if (/t3-citation:/i.test(key)) return undefined;
    return typeof value === "string" && /t3-citation:/i.test(value)
      ? scrubUnverifiedQuotes(value)
      : value;
  });
}
