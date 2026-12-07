import { useSyncExternalStore } from "react";

import { errorMessage } from "../errorMessage";
import { requestTitlecatBlob } from "../titlecat/titlecatAdmin";
import { decodeEntities } from "./mrkdwn";
import type { SlackFile } from "./slackApi";

// Slack file URLs (url_private, thumb_*) need the employee's Slack token, so the browser can't
// load them directly; the admin server proxies the bytes and Panther shows them as blob URLs.
// Entries are shared by every view showing the same file and revoked a while after the last one
// unmounts, so scrolling a virtualized list back and forth doesn't refetch.

export type SlackFileState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly url: string; readonly blob: Blob }
  | { readonly status: "error"; readonly message: string };

/** The admin server's proxy refuses anything larger. */
const SLACK_FILE_MAX_BYTES = 25 * 1024 * 1024;

export const fitsProxy = (file: SlackFile) => (file.size ?? 0) <= SLACK_FILE_MAX_BYTES;

interface Entry {
  state: SlackFileState;
  users: number;
  started: boolean;
  revokeTimer: ReturnType<typeof setTimeout> | null;
  readonly listeners: Set<() => void>;
}

const REVOKE_AFTER_MS = 60_000;
const LOADING: SlackFileState = { status: "loading" };
const entries = new Map<string, Entry>();

function fetchSlackFile(url: string) {
  return requestTitlecatBlob("/api/slack/file", { query: { url } });
}

function entryFor(url: string): Entry {
  let entry = entries.get(url);
  if (entry === undefined) {
    entry = { state: LOADING, users: 0, started: false, revokeTimer: null, listeners: new Set() };
    entries.set(url, entry);
  }
  return entry;
}

function settle(url: string, entry: Entry, state: SlackFileState) {
  if (entries.get(url) !== entry) {
    if (state.status === "ready") URL.revokeObjectURL(state.url);
    return;
  }
  entry.state = state;
  for (const listener of entry.listeners) listener();
}

function subscribe(url: string, listener: () => void) {
  const entry = entryFor(url);
  entry.users++;
  entry.listeners.add(listener);
  if (entry.revokeTimer !== null) clearTimeout(entry.revokeTimer);
  entry.revokeTimer = null;
  if (!entry.started) {
    entry.started = true;
    fetchSlackFile(url).then(
      (blob) => settle(url, entry, { status: "ready", url: URL.createObjectURL(blob), blob }),
      (error: unknown) => settle(url, entry, { status: "error", message: errorMessage(error) }),
    );
  }
  return () => {
    entry.users--;
    entry.listeners.delete(listener);
    if (entry.users > 0) return;
    entry.revokeTimer = setTimeout(() => {
      if (entry.users > 0 || entries.get(url) !== entry) return;
      entries.delete(url);
      if (entry.state.status === "ready") URL.revokeObjectURL(entry.state.url);
    }, REVOKE_AFTER_MS);
  };
}

/** A displayable URL for a private Slack file URL; null `url` stays loading without a request. */
export function useSlackFileUrl(url: string | null): SlackFileState {
  return useSyncExternalStore(
    (listener) => (url === null ? () => undefined : subscribe(url, listener)),
    () => (url === null ? LOADING : entryFor(url).state),
  );
}

/** Saves the original file through the proxy; falls back to Slack's own download link. */
export async function downloadSlackFile(file: SlackFile) {
  const source = file.url_private_download ?? file.url_private;
  if (source === undefined) return;
  const blob = !fitsProxy(file)
    ? null
    : await fetchSlackFile(file.url_private ?? source).catch(() => null);
  if (blob === null) {
    window.open(source, "_blank", "noopener");
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name ?? file.title ?? "file";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** The largest thumbnail at or under the size wanted. */
export function thumbnailUrl(file: SlackFile, size: "list" | "full"): string | null {
  return (
    (size === "full"
      ? (file.thumb_1024 ?? file.thumb_720 ?? file.thumb_480 ?? file.url_private)
      : (file.thumb_720 ?? file.thumb_480 ?? file.thumb_360)) ?? null
  );
}

async function asPng(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas.convertToBlob({ type: "image/png" });
}

/** Copies the image itself; the clipboard only takes PNG, so other formats are converted. */
export function copySlackImage(file: SlackFile) {
  const source = file.url_private ?? thumbnailUrl(file, "full");
  if (source === null) return Promise.reject(new Error("This file has no image to copy."));
  // Pass the promise straight to ClipboardItem so the copy stays tied to the click.
  const png = fetchSlackFile(source).then(asPng);
  return navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

/** Slack escapes &, < and > in file titles, as it does in message text. */
export const slackFileName = (file: SlackFile, fallback: string) =>
  decodeEntities(file.title ?? file.name ?? fallback);
