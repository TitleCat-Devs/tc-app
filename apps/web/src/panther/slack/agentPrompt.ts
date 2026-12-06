import { PROMPT_LINK_MAX_PROMPT_LENGTH } from "@t3tools/shared/promptLinks";

import { mrkdwnToPlainText, parseMrkdwn, type MentionNames } from "./mrkdwn";
import type { SlackMessage } from "./slackApi";
import { messageBodies, tsToDate, type MessageAuthor } from "./slackLogic";

const MAX_CONTEXT_MESSAGES = 15;

/**
 * The prompt "Ask my agent" opens a new thread with: the message, then as much recent context as
 * fits the deep link's prompt limit, oldest dropped first.
 */
export function buildAgentPrompt(input: {
  readonly conversation: string;
  readonly message: SlackMessage;
  readonly context: ReadonlyArray<SlackMessage>;
  readonly permalink: string | null;
  readonly author: (message: SlackMessage) => MessageAuthor;
  readonly names: MentionNames;
}): string {
  const line = (message: SlackMessage) => {
    const when = tsToDate(message.ts).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    const text = messageBodies(message)
      .map((body) => mrkdwnToPlainText(parseMrkdwn(body), input.names))
      .join("\n");
    const files = (message.files ?? [])
      .map((file) => `[file: ${file.name ?? file.title ?? file.id}]`)
      .join(" ");
    return `${input.author(message).name} (${when}): ${[text, files].filter(Boolean).join(" ")}`;
  };
  const head = [
    `Help me with this Slack message from ${input.conversation}.`,
    "",
    "Message:",
    line(input.message),
    ...(input.permalink ? ["", `Link: ${input.permalink}`] : []),
  ].join("\n");
  const context = input.context
    .filter((message) => message.ts !== input.message.ts)
    .slice(-MAX_CONTEXT_MESSAGES)
    .map(line);
  while (context.length > 0) {
    const prompt = `${head}\n\nRecent conversation, oldest first:\n${context.join("\n")}`;
    if (prompt.length <= PROMPT_LINK_MAX_PROMPT_LENGTH) return prompt;
    context.shift();
  }
  return head.slice(0, PROMPT_LINK_MAX_PROMPT_LENGTH);
}
