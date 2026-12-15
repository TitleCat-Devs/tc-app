import { TITLECAT_SLACK_WORKSPACE_URL } from "@t3tools/shared/forkBrand";
import { slackArchiveTarget } from "@t3tools/shared/panther/workspaceLink";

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
  readonly parent?: string | undefined;
}

const tsParam = (value: unknown) => {
  const ts = tsFromParam(value);
  return ts === null ? undefined : tsToParam(ts);
};

export function parseSlackSearch(raw: Record<string, unknown>): SlackSearch {
  const c = typeof raw.c === "string" && /^[A-Z0-9]{2,32}$/.test(raw.c) ? raw.c : undefined;
  const parent = c === undefined ? undefined : tsParam(raw.parent);
  return {
    c,
    at: c === undefined ? undefined : tsParam(raw.at),
    msg: c === undefined ? undefined : tsParam(raw.msg),
    ...(parent ? { parent } : {}),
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
  parentTs?: string | null,
): string {
  if (!channelId) return SLACK_WEB_HOME_URL;
  const base = teamId ? `${SLACK_CLIENT_URL}/${teamId}` : `${SLACK_WEB_HOME_URL}archives`;
  const message = messageTs ? `/${teamId ? messageTs : tsToParam(messageTs)}` : "";
  const thread = messageTs && parentTs ? `?thread_ts=${parentTs}&cid=${channelId}` : "";
  return `${base}/${channelId}${message}${thread}`;
}

export function slackPermalinkPath(url: URL): string | null {
  if (url.origin !== new URL(SLACK_WEB_HOME_URL).origin) return null;
  const link = slackArchiveTarget(url.pathname);
  if (!link) return null;
  const { channel, message } = link;
  const search = new URLSearchParams({ c: channel });
  if (message) search.set("at", message);
  const parent = tsFromParam(url.searchParams.get("thread_ts"));
  const conversation = url.searchParams.get("cid");
  if (message && parent && (conversation === null || conversation === channel))
    search.set("parent", tsToParam(parent));
  return `/slack?${search}`;
}
