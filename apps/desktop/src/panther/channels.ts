/** IPC channels Panther adds; kept out of ipc/channels.ts so upstream merges don't touch it. */
export const PANTHER_CALENDAR_READY_CHANNEL = "panther:calendar-ready";
export const PANTHER_CALENDAR_ASK_CHANNEL = "panther:calendar-ask";
export const PANTHER_TITLECAT_CHROME_MENU_CHANNEL = "panther:titlecat-chrome-menu";
export const PANTHER_CHROME_EXTENSION_CHANNEL = "panther:chrome-extension";
export const PANTHER_OPEN_WEB_LINK = "panther:open-web-link";
export const PANTHER_WORK_BROWSER = "panther:work-browser";
export const PANTHER_WORK_BROWSER_STATE = "panther:work-browser-state";
export const PANTHER_GRANOLA_CHANNEL = "panther:granola";
export const PANTHER_GRANOLA_AGENT_CHANNEL = "panther:granola-agent";
export const PANTHER_DRAFT_KEY_CHANNEL = "panther:draft-key";
export const PANTHER_CLONE_ACCESS_CHANNEL = "panther:clone-access";
export const PANTHER_GET_SLACK_WEBVIEW_CONFIG_CHANNEL = "panther:get-slack-webview-config";
export const PANTHER_CONNECT_SLACK_CHANNEL = "panther:connect-slack";
export const PANTHER_CANCEL_SLACK_CONNECT_CHANNEL = "panther:cancel-slack-connect";
export const PANTHER_WEB_APP_SIGN_IN_STATUS_CHANNEL = "panther:web-app-sign-in-status";
export const PANTHER_WEB_APP_SIGN_IN_CHANNEL = "panther:web-app-sign-in";
export const PANTHER_WEB_APP_SIGN_OUT_CHANNEL = "panther:web-app-sign-out";
export const PANTHER_WEB_APP_IMPORT_COOKIES_CHANNEL = "panther:web-app-import-cookies";
export const PANTHER_SLACK_HUDDLE_LAYOUT_CHANNEL = "panther:slack-huddle-layout";
export const PANTHER_SLACK_LINK_CLICK_CHANNEL = "panther:slack-link-click";
export const PANTHER_OPEN_SLACK_LINK_CHANNEL = "panther:open-slack-link";

/** Overlay bridge channels between Slack's guest preload and the host renderer's `<webview>`. */
export const PANTHER_SLACK_CONTEXT_CHANNEL = "panther:slack-context";
export const PANTHER_SLACK_UNREAD_CHANNEL = "panther:slack-unread";
export const PANTHER_SLACK_HUDDLE_CHANNEL = "panther:slack-huddle";
export const PANTHER_SLACK_VISIBLE_CHANNEL = "panther:slack-visible";
export const PANTHER_SLACK_ASK_CHANNEL = "panther:slack-ask";
export const PANTHER_SLACK_OPEN_SESSION_CHANNEL = "panther:slack-open-session";
export const PANTHER_SLACK_UNLINK_SESSION_CHANNEL = "panther:slack-unlink-session";
export const PANTHER_SLACK_PRESENCE_CHANNEL = "panther:slack-presence";

/** Native messaging between the Granola companion's service worker and the main process. */
export const GRANOLA_NATIVE_OPEN = "panther:granola-native-open";
export const GRANOLA_NATIVE_POST = "panther:granola-native-post";
export const GRANOLA_NATIVE_CLOSE = "panther:granola-native-close";
export const GRANOLA_NATIVE_MESSAGE = "panther:granola-native-message";
export const GRANOLA_NATIVE_DISCONNECT = "panther:granola-native-disconnect";
