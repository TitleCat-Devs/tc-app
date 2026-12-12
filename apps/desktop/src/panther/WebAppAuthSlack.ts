import {
  TITLECAT_ADMIN_HOSTNAME,
  TITLECAT_SLACK_HOSTNAME,
  TITLECAT_SLACK_WORKSPACE_URL,
} from "@t3tools/shared/forkBrand";
import type * as Electron from "electron";

const SLACK_AUTHORIZE = "https://slack.com/oauth/v2/authorize";
const PLUGIN_CALLBACK = `https://${TITLECAT_ADMIN_HOSTNAME}/session-archive/plugin/connections/slack/callback`;
const EMAIL_CALLBACK = `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-email/slack/oauth/callback`;

interface SlackAuthorization {
  readonly url: string;
  readonly team: string | null;
}

// Keep the workspace's URL intact. A second redirect_uri must never reach Slack.
export function slackAuthorization(raw: unknown): SlackAuthorization | null {
  if (
    typeof raw !== "string" ||
    raw.length > 8192 ||
    !raw.startsWith(`${SLACK_AUTHORIZE}?`) ||
    /[\s#]/.test(raw)
  ) {
    return null;
  }
  const params = new URL(raw).searchParams;
  const team = params.get("team");
  if (
    params.size !== (team === null ? 4 : 5) ||
    params.get("redirect_uri") !== PLUGIN_CALLBACK ||
    !params.get("client_id")?.trim() ||
    !params.get("user_scope")?.trim() ||
    !/^[\w-]{1,150}$/.test(params.get("state") ?? "") ||
    (team !== null && !/^[TE][A-Z0-9]+$/.test(team))
  ) {
    return null;
  }
  return { url: raw, team };
}

function allowedDestination(raw: string, approving: boolean) {
  const url = URL.parse(raw);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return false;
  if (url.hostname === "slack.com" || url.hostname.endsWith(".slack.com")) return true;
  if (url.hostname === "accounts.google.com" || url.hostname === "appleid.apple.com") return true;
  const target = url.origin + url.pathname;
  return approving && (target === PLUGIN_CALLBACK || target === EMAIL_CALLBACK);
}

function reachedWorkspace(raw: string, team: string | null) {
  const url = URL.parse(raw);
  if (!url || url.protocol !== "https:" || url.username || url.password) return false;
  if (url.host === "app.slack.com") {
    const client = /^\/client\/([TE][A-Z0-9]+)(?:\/|$)/.exec(url.pathname);
    return client !== null && (team === null || client[1] === team);
  }
  // Slack can show its "Open Slack" desktop handoff instead of entering the web client.
  const handoff =
    /^\/ssb\/(?:redirect|signin_redirect)(?:\/|$)/.test(url.pathname) ||
    url.pathname === "/app_redirect";
  if (!handoff) return false;
  const target = url.searchParams.get("team");
  if (team && target && target !== team) return false;
  return (
    url.host === TITLECAT_SLACK_HOSTNAME ||
    (url.host === "slack.com" && team !== null && target === team)
  );
}

export function startSlackConnect(
  window: Electron.BrowserWindow,
  authorization: SlackAuthorization,
) {
  const contents = window.webContents;
  let approving = false;
  const load = (url: string) => {
    // Chromium displays its retry page. Its load error can include the entire authorization URL.
    void window.loadURL(url).catch(() => undefined);
  };
  const approve = (url: string) => {
    if (approving || window.isDestroyed() || !reachedWorkspace(url, authorization.team)) return;
    approving = true;
    load(authorization.url);
  };
  contents.on("did-navigate", (_event, url) => approve(url));
  contents.on("did-navigate-in-page", (_event, url, main) => {
    if (main) approve(url);
  });
  contents.on("will-navigate", (event) => {
    if (!allowedDestination(event.url, approving)) event.preventDefault();
  });
  contents.on("will-redirect", (event) => {
    if (event.isMainFrame && !allowedDestination(event.url, approving)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    // Keep SSO in this window. A popup must not retain an opener or outlive cancellation.
    if (!approving && allowedDestination(url, false)) load(url);
    return { action: "deny" };
  });
  load(TITLECAT_SLACK_WORKSPACE_URL);
}
