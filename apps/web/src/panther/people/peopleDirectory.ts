import { useEffect, useSyncExternalStore } from "react";

import {
  cacheReady,
  clearCacheKeys,
  readCache,
  subscribeCache,
  writeCache,
} from "../persistedCache";
import { fetchUsers } from "../slack/slackApi";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { isTitlecatSignedIn } from "../titlecat/titlecatAdmin";

/**
 * Names and photos for email addresses, so Mail and Calendar can show people the way Gmail does.
 * Colleagues come from the TitleCat Slack directory: Google's People API only lists the
 * employee's saved contacts with the scopes Panther has, and those are usually empty.
 */
export interface Person {
  readonly name: string;
  readonly photo: string | undefined;
}

interface People {
  readonly fetchedAt: number;
  readonly byEmail: ReadonlyMap<string, Person>;
}

const KEY = "people:directory";
const MAX_AGE_MS = 12 * 3_600_000;
let inFlight: Promise<void> | null = null;
let failedAt = 0;
let lifetime = new AbortController();

export function forgetPeople() {
  lifetime.abort();
  lifetime = new AbortController();
  failedAt = 0;
  inFlight = null;
  clearCacheKeys(KEY);
}

onTitlecatSessionReset(forgetPeople);

async function refreshPeople(signal: AbortSignal) {
  await cacheReady;
  if (signal.aborted || !isTitlecatSignedIn()) return;
  const current = readCache<People>(KEY);
  const now = Date.now();
  if ((current && now - current.fetchedAt < MAX_AGE_MS) || now - failedAt < MAX_AGE_MS) return;
  try {
    const users = await fetchUsers(signal);
    if (signal.aborted) return;
    const byEmail = new Map<string, Person>();
    for (const user of users) {
      const email = user.profile?.email?.toLowerCase();
      if (!email || user.deleted || user.is_bot) continue;
      byEmail.set(email, {
        name: user.profile?.real_name || user.real_name || user.name,
        // Without a custom image Slack sends a generic picture; initials say more.
        photo: user.profile?.is_custom_image ? user.profile.image_72 : undefined,
      });
    }
    writeCache(KEY, { fetchedAt: Date.now(), byEmail } satisfies People);
  } catch {
    // Slack isn't connected or the request failed; initials stay, and we retry later.
    if (!signal.aborted) failedAt = Date.now();
  }
}

function ensurePeople() {
  const { signal } = lifetime;
  inFlight ??= refreshPeople(signal).finally(() => {
    if (!signal.aborted) inFlight = null;
  });
}

/** All known colleagues keyed by lowercase email, or undefined before the directory loads. */
export function usePeople(): ReadonlyMap<string, Person> | undefined {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the Slack directory at most twice a day
  useEffect(ensurePeople, []);
  return useSyncExternalStore(subscribeCache, () => readCache<People>(KEY)?.byEmail);
}

/** The person behind `email`, or undefined when the directory doesn't know them. */
export function usePerson(email: string | null | undefined): Person | undefined {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the Slack directory at most twice a day
  useEffect(ensurePeople, []);
  return useSyncExternalStore(subscribeCache, () =>
    email ? readCache<People>(KEY)?.byEmail.get(email.toLowerCase()) : undefined,
  );
}
