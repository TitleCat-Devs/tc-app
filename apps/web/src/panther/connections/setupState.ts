const SETUP_KEY = "panther:setup-complete";

// Setup belongs to this device. A signed-out user may have deliberately chosen local work.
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
