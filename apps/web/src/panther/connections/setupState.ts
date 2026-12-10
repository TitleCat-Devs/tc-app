import { isTitlecatSignedIn } from "../titlecat/titlecatAdmin";

const SETUP_KEY = "panther:setup-complete";

/** First run, or signed out of TitleCat: Panther opens on setup instead of Home. */
export function setupNeeded() {
  try {
    return localStorage.getItem(SETUP_KEY) === null || !isTitlecatSignedIn();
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
