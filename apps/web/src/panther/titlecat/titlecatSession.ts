import { subscribeTitlecatAuth, titlecatSessionId } from "./titlecatAdmin";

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
  subscribeTitlecatAuth(() => {
    const next = titlecatSessionId();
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
