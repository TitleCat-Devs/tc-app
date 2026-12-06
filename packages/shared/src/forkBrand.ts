// Panther is TitleCat's build of T3 Code. Every identifier here must differ from T3 Code's so
// both apps can be installed side by side without sharing data, deep links or OS registrations.
export const FORK_APP_NAME = "Panther";
export const FORK_APP_ID = "com.titlecat.workspace";
export const FORK_HOME_DIR_NAME = ".panther";
export const FORK_URL_SCHEME = "panther";
export const FORK_DEV_URL_SCHEME = "panther-dev";
export const FORK_CLI_COMMAND = "panther";
export const FORK_EXECUTABLE_NAME = "panther";
export const FORK_LINUX_DESKTOP_ENTRY = "com.titlecat.Panther";

/**
 * TitleCat's admin server, which Panther signs in to and calls for TitleCat, Google and Slack data.
 * Its CORS checks need the renderer's real `Origin`, so Desktop keeps that header for this host.
 */
export const TITLECAT_ADMIN_HOSTNAME = "app.titlecat.com";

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
