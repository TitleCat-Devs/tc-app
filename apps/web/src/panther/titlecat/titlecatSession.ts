import { isChromeSidePanel } from "../chrome-extension/runtime";
import { isTitlecatAuthReady, subscribeTitlecatAuth, titlecatSessionId } from "./titlecatAdmin";

const resets = new Set<() => void>();
let epoch = 0;

export function titlecatSessionEpoch() {
  return epoch;
}

/** Notify stores immediately when the authenticated workspace changes, including in another window. */
export function onTitlecatSessionReset(reset: () => void) {
  resets.add(reset);
  return () => {
    resets.delete(reset);
  };
}

if (typeof window !== "undefined") {
  // The opaque login ID survives token refresh and changes on every interactive login.
  let session = titlecatSessionId();
  let initialized = !isChromeSidePanel() || isTitlecatAuthReady();
  subscribeTitlecatAuth(() => {
    const next = titlecatSessionId();
    // Reopening Chrome restores the existing account from disk, including its saved drafts.
    if (!initialized) {
      initialized = true;
      session = next;
      return;
    }
    if (session === next) return;
    session = next;
    epoch += 1;
    for (const reset of resets) reset();
  });
  try {
    localStorage.removeItem("panther:titlecat-employee");
  } catch {
    // Older versions remembered an email here. It is no longer used.
  }
}
