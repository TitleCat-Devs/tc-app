/** IPC channels Panther adds; kept out of ipc/channels.ts so upstream merges don't touch it. */
export const PANTHER_OPEN_MEETING_CHANNEL = "panther:open-meeting";

/** Native messaging between the Granola companion's service worker and the main process. */
export const GRANOLA_NATIVE_OPEN = "panther:granola-native-open";
export const GRANOLA_NATIVE_POST = "panther:granola-native-post";
export const GRANOLA_NATIVE_CLOSE = "panther:granola-native-close";
export const GRANOLA_NATIVE_MESSAGE = "panther:granola-native-message";
export const GRANOLA_NATIVE_DISCONNECT = "panther:granola-native-disconnect";
