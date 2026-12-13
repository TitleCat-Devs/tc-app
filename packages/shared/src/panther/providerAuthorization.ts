import { TITLECAT_ADMIN_HOSTNAME } from "../forkBrand.ts";

export const SLACK_CALLBACK = `https://${TITLECAT_ADMIN_HOSTNAME}/session-archive/plugin/connections/slack/callback`;
const GOOGLE_CALLBACK = `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-email/oauth/callback`;

// Keep the service's original query intact. In particular, never accept a second redirect_uri.
function authorizationParams(raw: string, endpoint: string, callback: string) {
  if (raw.length > 8192 || !raw.startsWith(`${endpoint}?`) || /[\s#]/.test(raw)) {
    return null;
  }
  const params = new URL(raw).searchParams;
  if (
    new Set(params.keys()).size !== params.size ||
    params.get("redirect_uri") !== callback ||
    !params.get("client_id")?.trim() ||
    !/^[\w-]{1,150}$/.test(params.get("state") ?? "")
  ) {
    return null;
  }
  return params;
}

export function slackAuthorization(raw: unknown) {
  if (typeof raw !== "string") return null;
  const params = authorizationParams(raw, "https://slack.com/oauth/v2/authorize", SLACK_CALLBACK);
  if (!params) return null;
  const team = params.get("team");
  if (
    params.size !== (team === null ? 4 : 5) ||
    !params.get("user_scope")?.trim() ||
    (team !== null && !/^[TE][A-Z0-9]+$/.test(team))
  ) {
    return null;
  }
  return { url: raw, team, state: params.get("state")! };
}

export function isGoogleAuthorization(raw: string) {
  const params = authorizationParams(
    raw,
    "https://accounts.google.com/o/oauth2/v2/auth",
    GOOGLE_CALLBACK,
  );
  return (
    params?.get("response_type") === "code" &&
    !!params.get("scope")?.trim() &&
    !!params.get("nonce")?.trim() &&
    params.get("code_challenge_method") === "S256" &&
    /^[\w-]{43}$/.test(params.get("code_challenge") ?? "")
  );
}
