import { toastManager } from "../../components/ui/toast";
import { requestConfirmDialog } from "../../confirmDialog";
import { readLocalApi } from "../../localApi";
import { errorMessage } from "../errorMessage";
import { clearRefusedScopes } from "../slack/slackStore";
import {
  disconnectProvider,
  fetchConnectLink,
  fetchConnections,
  type ConnectionProvider,
} from "../titlecat/workspaceApi";
import { reloadSharedTitlecatQueries, useSharedTitlecatQuery } from "../useTitlecatQuery";

const CONNECTIONS = "connections";

/** Google and Slack connection status, one shared request for every view that shows it. */
export const useConnections = () => useSharedTitlecatQuery(CONNECTIONS, fetchConnections);

export function reloadConnections() {
  reloadSharedTitlecatQueries(CONNECTIONS);
}

export const PROVIDER_NAMES: Readonly<Record<ConnectionProvider, string>> = {
  google: "Google",
  slack: "Slack",
};

// Consent finishes in the system browser, so Panther checks again whenever its window comes back.
const WATCH_MS = 15 * 60_000;
let stopWatching: (() => void) | null = null;

function refreshOnReturn(provider: ConnectionProvider, onReturn: (() => void) | undefined) {
  stopWatching?.();
  const refresh = () => {
    if (document.visibilityState !== "visible") return;
    if (provider === "slack") clearRefusedScopes();
    reloadConnections();
    onReturn?.();
  };
  const timer = setTimeout(() => stopWatching?.(), WATCH_MS);
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  stopWatching = () => {
    clearTimeout(timer);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
    stopWatching = null;
  };
}

/**
 * Opens the provider's consent page in the browser; also how a working account reconnects.
 * `onReturn` runs each time Panther's window comes back while the consent may have finished.
 */
export async function connectAccount(provider: ConnectionProvider, onReturn?: () => void) {
  const name = PROVIDER_NAMES[provider];
  try {
    // The link expires within minutes, so each click asks for a new one.
    const url = await fetchConnectLink(provider);
    const shell = readLocalApi()?.shell;
    if (shell === undefined) window.open(url, "_blank", "noopener,noreferrer");
    else await shell.openExternal(url);
  } catch (error) {
    toastManager.add({
      type: "error",
      title: `Couldn't start connecting ${name}`,
      description: errorMessage(error),
    });
    return;
  }
  refreshOnReturn(provider, onReturn);
  toastManager.add({
    type: "info",
    title: `Finish connecting ${name} in your browser`,
    description: "Panther checks again when you come back.",
  });
}

export async function disconnectAccount(provider: ConnectionProvider) {
  const name = PROVIDER_NAMES[provider];
  const confirmed = await requestConfirmDialog(
    `Disconnect ${name}? Panther stops reading and sending ${
      provider === "google" ? "mail and calendar events" : "Slack messages"
    } as you until you connect it again.`,
    { variant: "destructive" },
  );
  if (confirmed !== true) return;
  try {
    await disconnectProvider(provider);
  } catch (error) {
    toastManager.add({
      type: "error",
      title: `Couldn't disconnect ${name}`,
      description: errorMessage(error),
    });
    return;
  }
  reloadConnections();
  toastManager.add({ type: "success", title: `${name} disconnected` });
}
