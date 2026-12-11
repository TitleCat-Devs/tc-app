import { isTitlecatSignedIn, subscribeTitlecatAuth } from "./titlecatAdmin";
import { fetchConnections } from "./workspaceApi";

// Which employee the TitleCat session belongs to, so one employee's data never reaches another on
// a shared machine. Stores drop in-memory state in `onTitlecatSessionReset` and keep local data
// under the employee's email (`readEmployeeItem`). `/api/connections` names the employee; the last
// one is remembered so startup reads are synchronous.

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
// Builds before per-employee keys kept one copy for whoever was signed in. Only the session that
// was already signed in when this page loaded can own it; anyone else's reads discard it.
let legacyPending = signedIn && employee === null;
let legacyOwner: string | null = null;

const resets = new Set<() => void>();
const employeeListeners = new Set<() => void>();

/** Calls `listener` when the signed-in employee changes, so employee-scoped reads load again. */
export function subscribeTitlecatEmployee(listener: () => void) {
  employeeListeners.add(listener);
  return () => {
    employeeListeners.delete(listener);
  };
}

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
  if (next !== null && legacyPending) {
    legacyPending = false;
    legacyOwner = next;
  }
  try {
    if (next === null) localStorage.removeItem(EMPLOYEE_KEY);
    else localStorage.setItem(EMPLOYEE_KEY, next);
  } catch {
    // Storage blocked: the employee is identified again on the next load.
  }
  for (const listener of employeeListeners) listener();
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
    legacyPending = false;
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

/** `base` under the signed-in employee, for matching storage events; null when unknown. */
export function employeeStorageKey(base: string) {
  return employee === null ? null : `${base}:${employee}`;
}

/** The signed-in employee's copy of `base`, or null when there is none or no employee yet. */
export function readEmployeeItem(base: string): string | null {
  const key = employeeStorageKey(base);
  if (key === null) return null;
  try {
    const value = localStorage.getItem(key);
    if (value !== null) return value;
    const legacy = localStorage.getItem(base);
    if (legacy === null) return null;
    localStorage.removeItem(base);
    if (employee !== legacyOwner) return null;
    localStorage.setItem(key, legacy);
    return legacy;
  } catch {
    return null;
  }
}

/** Saves `value` for the signed-in employee; does nothing before the employee is known. */
export function writeEmployeeItem(base: string, value: string) {
  const key = employeeStorageKey(base);
  if (key === null) return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage full or blocked: the value holds in memory for this session.
  }
}
