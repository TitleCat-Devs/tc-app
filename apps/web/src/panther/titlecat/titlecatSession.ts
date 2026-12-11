import { isTitlecatSignedIn, subscribeTitlecatAuth } from "./titlecatAdmin";
import { fetchConnections } from "./workspaceApi";

// Tracks which employee the TitleCat session belongs to so one employee's in-memory data never
// leaks to another on a shared machine. Stores clear state via `onTitlecatSessionReset`.

const EMPLOYEE_KEY = "panther:titlecat-employee";
const IDENTIFY_RETRY_MS = 30_000;

function storedEmployee() {
  try {
    return localStorage.getItem(EMPLOYEE_KEY);
  } catch {
    return null;
  }
}

// Node unit tests import stores built on this, and Node has no window or localStorage.
const inBrowser = typeof window !== "undefined";

let signedIn = inBrowser && isTitlecatSignedIn();
let employee = signedIn ? storedEmployee() : null;

const resets = new Set<() => void>();

/**
 * Runs `reset` when a session ends: on sign-out, or when another employee's session replaces it.
 * Stores clear what they hold in memory for the previous employee, including unsent work.
 */
export function onTitlecatSessionReset(reset: () => void) {
  resets.add(reset);
  return () => {
    resets.delete(reset);
  };
}

function runResets() {
  for (const reset of resets) reset();
}

function setEmployee(next: string | null) {
  if (next === employee) return;
  if (employee !== null && next !== null) runResets();
  employee = next;
  try {
    if (next === null) localStorage.removeItem(EMPLOYEE_KEY);
    else localStorage.setItem(EMPLOYEE_KEY, next);
  } catch {
    // Storage blocked: the employee is identified again on the next load.
  }
}

let authEpoch = 0;
let identifying = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function identify() {
  if (identifying) return;
  identifying = true;
  const epoch = authEpoch;
  clearTimeout(retryTimer);
  void fetchConnections()
    .then(
      (connections) => {
        if (epoch === authEpoch && signedIn) setEmployee(connections.employee.toLowerCase());
      },
      () => {
        if (epoch === authEpoch && signedIn && employee === null) {
          retryTimer = setTimeout(identify, IDENTIFY_RETRY_MS);
        }
      },
    )
    .finally(() => {
      identifying = false;
      // The session changed while this request ran; ask about the new one.
      if (epoch !== authEpoch && signedIn) identify();
    });
}

function onAuthChange() {
  authEpoch += 1;
  const now = isTitlecatSignedIn();
  if (!now) {
    clearTimeout(retryTimer);
    if (signedIn) {
      signedIn = false;
      runResets();
    }
    setEmployee(null);
    return;
  }
  signedIn = true;
  identify();
}

if (inBrowser) {
  subscribeTitlecatAuth(onAuthChange);
  window.addEventListener("storage", (event) => {
    if (event.key === EMPLOYEE_KEY && signedIn && event.newValue !== null) {
      setEmployee(event.newValue);
    }
  });
  if (signedIn && employee === null) identify();
}
