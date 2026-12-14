import { TITLECAT_SLACK_WORKSPACE_URL } from "@t3tools/shared/forkBrand";

import { tsFromParam, tsToParam } from "./slackLogic";

/** TitleCat's Slack workspace URL: jumps straight to TitleCat sign-in when signed out, or the workspace when signed in. */
export const SLACK_WEB_HOME_URL = TITLECAT_SLACK_WORKSPACE_URL;
const SLACK_CLIENT_URL = "https://app.slack.com/client";

export interface SlackSearch {
  /** Conversation ID (channel, group, or DM) to jump to inside Slack. */
  readonly c?: string | undefined;
  /** Message timestamp (`p<digits>` or `seconds.micros`), used by `itemRef` links. */
  readonly at?: string | undefined;
  /** Alias for `at`, for direct message deep-links. */
  readonly msg?: string | undefined;
}

const tsParam = (value: unknown) => {
  const ts = tsFromParam(value);
  return ts === null ? undefined : tsToParam(ts);
};

export function parseSlackSearch(raw: Record<string, unknown>): SlackSearch {
  const c = typeof raw.c === "string" && /^[A-Z0-9]{2,32}$/.test(raw.c) ? raw.c : undefined;
  return {
    c,
    at: c === undefined ? undefined : tsParam(raw.at),
    msg: c === undefined ? undefined : tsParam(raw.msg),
  };
}

export function slackSearchMessageTs(search: SlackSearch): string | null {
  return tsFromParam(search.msg ?? search.at);
}

/** Deep-link URL into the Slack web client for an optional workspace, channel, and message. */
export function slackWebUrl(
  teamId: string | null,
  channelId?: string,
  messageTs?: string | null,
): string {
  if (!channelId) return SLACK_WEB_HOME_URL;
  if (!teamId) {
    return `${SLACK_WEB_HOME_URL}archives/${channelId}${messageTs ? `/${tsToParam(messageTs)}` : ""}`;
  }
  if (messageTs) return `${SLACK_CLIENT_URL}/${teamId}/${channelId}/${messageTs}`;
  return `${SLACK_CLIENT_URL}/${teamId}/${channelId}`;
}
