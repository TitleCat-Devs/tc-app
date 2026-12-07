import { useSharedTitlecatQuery } from "../useTitlecatQuery";
import { fetchConversationMembers } from "./slackApi";

/** A conversation's member IDs, shared by its header, members list and mention picker. */
export function useConversationMembers(channel: string | undefined) {
  return useSharedTitlecatQuery(`slack-members:${channel ?? ""}`, (signal) =>
    channel === undefined ? Promise.resolve(null) : fetchConversationMembers(channel, signal),
  );
}
