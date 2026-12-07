import { useEffect, useSyncExternalStore } from "react";

import { cacheReady, readCache, subscribeCache, writeCache } from "../persistedCache";
import { fetchUsers } from "../slack/slackApi";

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

async function refreshPeople() {
  await cacheReady;
  const current = readCache<People>(KEY);
  const now = Date.now();
  if ((current && now - current.fetchedAt < MAX_AGE_MS) || now - failedAt < MAX_AGE_MS) return;
  try {
    const users = await fetchUsers();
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
    failedAt = Date.now();
  }
}

function ensurePeople() {
  inFlight ??= refreshPeople().finally(() => {
    inFlight = null;
  });
}

/** The person behind `email`, or undefined when the directory doesn't know them. */
export function usePerson(email: string | null | undefined): Person | undefined {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the Slack directory at most twice a day
  useEffect(ensurePeople, []);
  return useSyncExternalStore(subscribeCache, () =>
    email ? readCache<People>(KEY)?.byEmail.get(email.toLowerCase()) : undefined,
  );
}

/** Everyone the directory knows, by lowercase email, for suggesting people as the user types. */
export function usePeople(): ReadonlyMap<string, Person> | undefined {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the Slack directory at most twice a day
  useEffect(ensurePeople, []);
  return useSyncExternalStore(subscribeCache, () => readCache<People>(KEY)?.byEmail);
}
