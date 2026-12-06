import { PROMPT_LINK_MAX_PROMPT_LENGTH } from "@t3tools/shared/promptLinks";

import { formatMailDate, htmlToText } from "./compose";
import { formatAddress, type ParsedMessage, splitQuotedText } from "./mime";

function messageBody(message: ParsedMessage) {
  const text = message.content.text ?? htmlToText(message.content.html ?? "");
  return splitQuotedText(text).body;
}

function truncate(text: string, max: number) {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 2)).trimEnd()} …`;
}

/**
 * The prompt behind "Draft with my agent": the thread as plain text, newest message last and
 * kept whole where possible, sized to fit a `/new?prompt=` link.
 */
export function buildAgentDraftPrompt(
  messages: readonly ParsedMessage[],
  myEmail: string,
  maxLength = PROMPT_LINK_MAX_PROMPT_LENGTH,
): string {
  const sent = messages.filter((message) => !message.labelIds.includes("DRAFT"));
  const subject = sent[0]?.subject || messages[0]?.subject || "(no subject)";
  const intro = [
    `Draft a reply from me (${myEmail}) to the email thread below.`,
    "Match the tone of my earlier messages, keep it concise, and answer every open question.",
    "Show me the draft to review. Do not send anything.",
    "",
    `Subject: ${subject}`,
  ].join("\n");

  const render = (message: ParsedMessage, body: string) =>
    [
      `--- ${message.from ? formatAddress(message.from) : "Unknown sender"}, ${formatMailDate(message.date)}`,
      ...(message.to.length > 0 ? [`To: ${message.to.map(formatAddress).join(", ")}`] : []),
      ...(message.cc.length > 0 ? [`Cc: ${message.cc.map(formatAddress).join(", ")}`] : []),
      "",
      body,
    ].join("\n");

  const bodies = sent.map(messageBody);
  const assemble = (from: number, olderLimit: number) => {
    const omitted = from > 0 ? [`(${from} earlier message${from === 1 ? "" : "s"} omitted)`] : [];
    const rendered = sent.slice(from).map((message, offset) => {
      const index = from + offset;
      const body =
        index === sent.length - 1 ? bodies[index]! : truncate(bodies[index]!, olderLimit);
      return render(message, body);
    });
    return [intro, ...omitted, ...rendered].join("\n\n");
  };

  for (let from = 0; from < sent.length; from++) {
    for (const olderLimit of [Number.POSITIVE_INFINITY, 1500, 600, 200]) {
      const prompt = assemble(from, olderLimit);
      if (prompt.length <= maxLength) return prompt;
    }
  }
  return truncate(assemble(Math.max(0, sent.length - 1), 0), maxLength);
}
