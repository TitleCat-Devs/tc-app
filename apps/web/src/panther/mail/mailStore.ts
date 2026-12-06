import { useSyncExternalStore } from "react";

import { useTitlecatSignedIn } from "../useTitlecatQuery";
import type { GmailLabel } from "./gmailApi";
import type { UnreadCount } from "./mailModel";

/**
 * Labels and unread counts for the signed-in Gmail account. The page loads them and the sidebar's
 * Mail navigation reads them, so both show the same counts from one fetch.
 */
export interface MailFolders {
  readonly email: string;
  readonly labels: ReadonlyMap<string, GmailLabel> | null;
  readonly unread: ReadonlyMap<string, UnreadCount>;
}

let folders: MailFolders | null = null;
const folderListeners = new Set<() => void>();
const composeListeners = new Set<() => void>();

function subscribe(listener: () => void) {
  folderListeners.add(listener);
  return () => {
    folderListeners.delete(listener);
  };
}

function publish(next: MailFolders | null) {
  folders = next;
  for (const listener of folderListeners) listener();
}

/** Null while signed out of TitleCat, so the last account's counts never outlive its session. */
export function useMailFolders() {
  const signedIn = useTitlecatSignedIn();
  const current = useSyncExternalStore(subscribe, () => folders);
  return signedIn ? current : null;
}

export function updateMailFolders(email: string, update: (current: MailFolders) => MailFolders) {
  publish(update(folders?.email === email ? folders : { email, labels: null, unread: new Map() }));
}

/** The sidebar's Compose button opens the page's composer, which owns compose state. */
export function requestCompose() {
  for (const listener of composeListeners) listener();
}

export function onComposeRequest(listener: () => void) {
  composeListeners.add(listener);
  return () => {
    composeListeners.delete(listener);
  };
}
