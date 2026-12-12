import { isWebUrl } from "../../browser/webUrl";
import { toastManager } from "../../components/ui/toast";
import { requestConfirmDialog } from "../../confirmDialog";
import { accountChanged, onAccountChange } from "./accountChanges";
import { readLocalApi } from "../../localApi";
import { CALENDAR_KEY } from "../home/homeData";
import { clearPersonalMailbox } from "../mail/mailSync";
import { forgetPeople } from "../people/peopleDirectory";
import { clearSlackWorkspace } from "../slack/slackStore";
import { errorMessage } from "../errorMessage";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import {
  disconnectProvider,
  fetchConnectLink,
  fetchConnections,
  type ConnectionProvider,
} from "../titlecat/workspaceApi";
import {
  forgetSharedTitlecatQuery,
  reloadSharedTitlecatQueries,
  useSharedTitlecatQuery,
} from "../useTitlecatQuery";

const CONNECTIONS = "volatile:connections";
const WATCH_MS = 15 * 60_000;
let watch: { readonly provider: ConnectionProvider; readonly stop: () => void } | null = null;

onTitlecatSessionReset(() => watch?.stop());

onAccountChange((provider, reason) => {
  if (provider === "granola") return;
  if (provider === "google") {
    clearPersonalMailbox();
    forgetSharedTitlecatQuery(CALENDAR_KEY);
  } else {
    clearSlackWorkspace();
    forgetPeople();
  }
  if (reason === "other-window") reloadConnections();
});

async function loadConnections(signal: AbortSignal) {
  const active = watch;
  const connections = await fetchConnections(signal);
  if (active && active === watch && !signal.aborted) {
    const status = connections[active.provider];
    if (status.connected && !status.unavailable && !status.missingScopes?.length) {
      active.stop();
      accountChanged(active.provider);
    }
  }
  return connections;
}

/** Google and Slack connection status, one shared request for every view that shows it. */
export const useConnections = () => useSharedTitlecatQuery(CONNECTIONS, loadConnections);

export function reloadConnections() {
  reloadSharedTitlecatQueries(CONNECTIONS);
}

export const PROVIDER_NAMES: Readonly<Record<ConnectionProvider, string>> = {
  google: "Google",
  slack: "Slack",
};

function refreshOnReturn(provider: ConnectionProvider, onReturn: (() => void) | undefined) {
  watch?.stop();
  // Browsers often dispatch both visibilitychange and focus for the same return.
  let away = true;
  const leave = () => {
    away = true;
  };
  const refresh = () => {
    if (document.visibilityState !== "visible") return leave();
    if (!away) return;
    away = false;
    reloadConnections();
    onReturn?.();
  };
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener("blur", leave);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
    watch = null;
  };
  const timer = setTimeout(stop, WATCH_MS);
  window.addEventListener("blur", leave);
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  watch = { provider, stop };
}

/** A fresh consent link is requested for each sign-in because it expires within minutes. */
export async function connectAccount(provider: ConnectionProvider, onReturn?: () => void) {
  const name = PROVIDER_NAMES[provider];
  let tab: Window | null = null;
  try {
    // Open during the actual click. Waiting for the API first trips browser popup blockers.
    const shell = window.desktopBridge ? readLocalApi()?.shell : undefined;
    if (shell === undefined) {
      tab = window.open("about:blank", "_blank");
      if (tab === null) throw new Error("Allow pop-ups for Panther and try again.");
      tab.opener = null;
    }
    const url = await fetchConnectLink(provider);
    if (!isWebUrl(url)) throw new Error("The sign-in link is invalid. Try again.");
    if (shell) await shell.openExternal(url);
    else if (tab && !tab.closed) tab.location.replace(url);
    else return false;
  } catch (error) {
    tab?.close();
    toastManager.add({
      type: "error",
      title: `Couldn't start connecting ${name}`,
      description: errorMessage(error),
    });
    return false;
  }
  refreshOnReturn(provider, onReturn);
  toastManager.add({
    type: "info",
    title: `Finish connecting ${name} in your browser`,
    description: "Panther checks again when you come back.",
  });
  return true;
}

export async function disconnectAccount(provider: ConnectionProvider) {
  const sessionId = titlecatSessionId();
  if (sessionId === null) return;
  const name = PROVIDER_NAMES[provider];
  const confirmed = await requestConfirmDialog(
    `Disconnect ${name}? Panther loses access to your ${
      provider === "google" ? "mail, contacts and calendar" : "Slack messages"
    } through TitleCat. Unsent items from this account will need to be attached again. Desktop app logins stay in place.`,
    { variant: "destructive" },
  );
  if (confirmed !== true || titlecatSessionId() !== sessionId) return;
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
  if (titlecatSessionId() !== sessionId) return;
  if (watch?.provider === provider) watch.stop();
  accountChanged(provider);
  reloadConnections();
  toastManager.add({ type: "success", title: `${name} disconnected` });
}
