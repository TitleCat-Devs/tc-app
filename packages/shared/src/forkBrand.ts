// Panther is TitleCat's build of T3 Code. Every identifier here must differ from T3 Code's so
// both apps can be installed side by side without sharing data, deep links or OS registrations.
export const FORK_APP_NAME = "Panther";
export const FORK_APP_ID = "com.titlecat.workspace";
export const FORK_HOME_DIR_NAME = ".panther";
export const FORK_URL_SCHEME = "panther";
export const FORK_DEV_URL_SCHEME = "panther-dev";
export const FORK_SETUP_PATH = "/setup";
export const FORK_CLI_COMMAND = "panther";
export const FORK_EXECUTABLE_NAME = "panther";
export const FORK_LINUX_DESKTOP_ENTRY = "com.titlecat.Panther";

/**
 * Replaces T3 Code's product name in every string of a plain value, such as the packaging config's
 * macOS permission prompts. Identifiers (app IDs, schemes, executable names) are set explicitly.
 */
export function rebrandDisplayStrings<Value>(value: Value): Value {
  if (typeof value === "string") return value.replaceAll("T3 Code", FORK_APP_NAME) as Value;
  if (Array.isArray(value)) return value.map(rebrandDisplayStrings) as Value;
  if (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, rebrandDisplayStrings(entry)]),
    ) as Value;
  }
  return value;
}

/** Thread tags every client hides from thread lists, whatever the hide-tag setting says. */
export const FORK_HIDDEN_THREAD_TAGS: ReadonlyArray<string> = ["panther-brief"];

/**
 * TitleCat's admin server, which Panther signs in to and calls for TitleCat, Google and Slack data.
 * Its CORS checks need the renderer's real `Origin`, so Desktop keeps that header for this host.
 */
export const TITLECAT_ADMIN_HOSTNAME = "app.titlecat.com";

export const PANTHER_CONNECT_URL = "https://panther.titlecat.com";
export const PANTHER_MAC_RELEASE_URL = "https://d26dwlusf44lwh.cloudfront.net/mac";
export const PANTHER_REPOSITORY = "TitleCat-Devs/tc-app";

/** Public Chrome manifest key. It fixes the OAuth callback ID across unpacked installations. */
export const FORK_CHROME_EXTENSION_PUBLIC_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEArcYYPcasxaRRQ3zI0XzR0CzJgS9sPDrXwYlAB7LHpXGWcb7z4Ywrl8VnUk3wlaf5XD0l9kp5pEHa0XRXyk/bM12hC//W6rWClVVVKlUCYooKZlxYQ3C09X4qvuNL+s++Kb4F6fHZQ2tdoVhE6Y/Ew5/Gu7PRANoUQdKb+TIQaBDYKROl18G2OOrGF0ywviuKfIfchr2D5PzmhMyrc1b/Eiln8ITBmFnhCTESJf29OGMScaI8c1hUYPMyXBHdhgGqYhdLRbi8LijOSfhlBgjJRjToRJ3psnNGAmmL9lhpCwWYZJVTvzBqMJ6T5gmWs5pyP2U+UnpLIMwovdZRP0dPvwIDAQAB";

export const TITLECAT_REPOSITORY = "TitleCat-Devs/titlecat";
export const TITLECAT_REPOSITORY_URL = `https://github.com/${TITLECAT_REPOSITORY}`;
export const TITLECAT_REMOTE_URL = `${TITLECAT_REPOSITORY_URL}.git`;
export const TITLECAT_SSH_REMOTE_URL = `git@github.com:${TITLECAT_REPOSITORY}.git`;

/** TitleCat's Slack workspace, used so embedded Slack opens straight on TitleCat's sign-in page. */
export const TITLECAT_SLACK_HOSTNAME = "titlecat.slack.com";
export const TITLECAT_SLACK_WORKSPACE_URL = `https://${TITLECAT_SLACK_HOSTNAME}/`;

/** Where TitleCat's OAuth sign-in returns to: a web route, and `panther://app/titlecat-callback` on desktop. */
export const TITLECAT_CALLBACK_PATH = "/titlecat-callback";

/**
 * The desktop renderer URL for a TitleCat sign-in deep link (`panther://app/titlecat-callback?…`),
 * or null when `value` is not one for this build. The renderer uses hash routing, so the route
 * and its query move behind `#`.
 */
export function titlecatDesktopCallbackUrl(value: string, development: boolean): string | null {
  const scheme = development ? FORK_DEV_URL_SCHEME : FORK_URL_SCHEME;
  try {
    const url = new URL(value);
    if (
      url.protocol !== `${scheme}:` ||
      url.host !== "app" ||
      url.pathname !== TITLECAT_CALLBACK_PATH ||
      url.username ||
      url.password ||
      value.length > 4096
    ) {
      return null;
    }
    return `${scheme}://app/#${TITLECAT_CALLBACK_PATH}${url.search}`;
  } catch {
    return null;
  }
}

const TEAM_LINK_PREFIX = "https://" + TITLECAT_ADMIN_HOSTNAME + "/titlecat-admin/thread/";

/** Links carry only the revocable publication ID. The workspace still authenticates the reader. */
export function teamThreadLink(sessionId: string): string | null {
  return /^thread:[a-f0-9]{32}$/.test(sessionId) ? TEAM_LINK_PREFIX + sessionId.slice(7) : null;
}

export function teamThreadAppPath(value: string): string | null {
  for (const prefix of [
    TEAM_LINK_PREFIX,
    FORK_URL_SCHEME + "://app/team/",
    FORK_DEV_URL_SCHEME + "://app/team/",
  ]) {
    if (!value.startsWith(prefix)) continue;
    const id = value.slice(prefix.length);
    return /^[a-f0-9]{32}$/.test(id)
      ? "/sessions?session=thread%3A" + id + "&openOriginal=1"
      : null;
  }
  return null;
}
