import { toastManager } from "~/components/ui/toast";

import { useAskThread } from "../ai/askThread";
import { promptConversationLabel, summaryBriefItem } from "./agentPrompt";
import { getReadMark, markKey } from "./readState";
import { fetchHistoryRange, type SlackConversation } from "./slackApi";
import { compareTs, conversationName, messageAuthor, userDisplayName } from "./slackLogic";
import type { SlackDirectory } from "./slackStore";
import { errorMessage } from "../errorMessage";
import { presentRefs, slackConversationRef } from "../links/itemRef";

export type SummaryRange =
  | { readonly kind: "unreads" }
  | { readonly kind: "week" }
  /** Whole local days, `from` through `to`. */
  | { readonly kind: "custom"; readonly from: Date; readonly to: Date };

const DAY_MS = 86_400_000;
const toTs = (ms: number) => (ms / 1000).toFixed(6);

const shortDate = (date: Date) =>
  date.toLocaleDateString(undefined, { month: "short", day: "numeric" });

function rangeLabel(range: SummaryRange) {
  if (range.kind === "unreads") return "my unread messages";
  if (range.kind === "week") return "the last 7 days";
  return range.from.toDateString() === range.to.toDateString()
    ? shortDate(range.from)
    : `${shortDate(range.from)} to ${shortDate(range.to)}`;
}

/**
 * Starts an agent thread that summarizes a conversation over a range, with that range's messages
 * as the thread's context.
 */
export function useSummarizeConversation() {
  const ask = useAskThread();
  return async (
    directory: SlackDirectory,
    conversation: SlackConversation,
    range: SummaryRange,
  ): Promise<void> => {
    const me = directory.identity.user_id;
    const label = promptConversationLabel(conversation, directory.users, me);
    const lastRead = getReadMark(markKey(directory.identity.team_id, conversation.id));
    if (range.kind === "unreads" && lastRead === undefined) {
      toastManager.add({ type: "info", title: `Nothing unread in ${label}` });
      return;
    }
    const bounds =
      range.kind === "unreads"
        ? { oldest: lastRead ?? "0" }
        : range.kind === "week"
          ? { oldest: toTs(Date.now() - 7 * DAY_MS) }
          : {
              oldest: toTs(new Date(range.from).setHours(0, 0, 0, 0)),
              latest: toTs(new Date(range.to).setHours(23, 59, 59, 999)),
            };
    const fetched = await fetchHistoryRange(conversation.id, bounds).catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: `Couldn't load ${label}`,
        description: errorMessage(error),
      });
      return null;
    });
    if (fetched === null) return;
    const messages = fetched
      .filter(
        (message) =>
          range.kind !== "unreads" || lastRead === undefined || compareTs(message.ts, lastRead) > 0,
      )
      .toReversed();
    const when = rangeLabel(range);
    if (messages.length === 0) {
      toastManager.add({
        type: "info",
        title:
          range.kind === "unreads"
            ? `Nothing unread in ${label}`
            : `No messages in ${label} from ${when}`,
      });
      return;
    }
    const item = summaryBriefItem({
      conversationId: conversation.id,
      conversation: label,
      me: userDisplayName(directory.users.get(me)) ?? directory.identity.user,
      range: when,
      messages,
      author: (message) => messageAuthor(message, directory.users, directory.bots),
      names: {
        user: (id) => userDisplayName(directory.users.get(id)),
        channel: (id) => directory.conversationsById.get(id)?.name,
      },
    });
    const name = conversationName(conversation, directory.users, me);
    await ask(item, `Summarize ${when} in ${label}.`, {
      title: `Summary of ${label}`,
      links: presentRefs([
        slackConversationRef(
          conversation.id,
          conversation.is_im || conversation.is_mpim ? name : `#${name}`,
          conversation.topic?.value || conversation.purpose?.value,
        ),
      ]),
    });
  };
}
