import { FORK_SETUP_PATH, TITLECAT_CALLBACK_PATH } from "@t3tools/shared/forkBrand";

const SETUP_KEY = "panther:setup-complete";

export function setupSupportRoute(pathname: string) {
  return pathname === TITLECAT_CALLBACK_PATH || /^\/settings(?:\/|$)/.test(pathname);
}

export function setupDefersDesktopLinks(pathname: string) {
  return (
    (pathname.replace(/\/$/, "") === FORK_SETUP_PATH || setupSupportRoute(pathname)) &&
    setupNeeded()
  );
}

// This records finishing the checklist on this device. It never grants access to an account.
export function setupNeeded() {
  try {
    return localStorage.getItem(SETUP_KEY) === null;
  } catch {
    // Without storage there is nowhere to remember finishing setup; don't show it every launch.
    return false;
  }
}

export function completeSetup() {
  try {
    localStorage.setItem(SETUP_KEY, "1");
  } catch {
    // Setup shows again next launch; nothing else depends on it.
  }
}
