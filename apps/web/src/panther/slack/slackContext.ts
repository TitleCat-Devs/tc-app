import { createContext, use } from "react";

import type { SlackMessage } from "./slackApi";
import type { SlackDirectory } from "./slackStore";

export interface SlackActions {
  readonly directory: SlackDirectory;
  readonly openConversation: (
    channel: string,
    focusTs?: string | null,
    thread?: { readonly threadTs: string; readonly focusTs: string | null } | null,
  ) => void;
  readonly openThread: (channel: string, threadTs: string, focusTs?: string | null) => void;
  /** Right-hand panels: a person's profile, a conversation's details, an app card. */
  readonly openProfile: (userId: string) => void;
  readonly openDetails: (channel: string) => void;
  readonly openCard: (channel: string, ts: string, attachment: number) => void;
  readonly askAgent: (
    channel: string,
    message: SlackMessage,
    context: ReadonlyArray<SlackMessage>,
  ) => void;
}

export const SlackContext = createContext<SlackActions | null>(null);

export function useSlack(): SlackActions {
  const actions = use(SlackContext);
  if (actions === null) throw new Error("useSlack must be used inside the Slack page.");
  return actions;
}
