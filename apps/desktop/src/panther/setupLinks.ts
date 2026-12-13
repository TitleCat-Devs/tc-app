import { readPairingAppLink } from "@t3tools/shared/remote";

// The renderer remounts on the way into Settings and again when setup finishes.
// Leave ordinary links in the main process until the destination can actually open.
export function takeReadyLinks(pending: string[], pairingOnly: boolean) {
  const links = pending.splice(0);
  if (!pairingOnly) return links;
  const ready: string[] = [];
  for (const url of links) {
    if (readPairingAppLink(url) === null) pending.push(url);
    else ready.push(url);
  }
  return ready;
}
