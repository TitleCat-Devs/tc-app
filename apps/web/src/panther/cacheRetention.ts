/**
 * How long Panther's persisted cache keeps each kind of entry. The first rule whose prefix
 * matches a key applies. `owner` names a key holding the account the entries belong to; entries
 * under the prefix for any other account are dropped.
 */
interface RetentionRule {
  readonly prefix: string;
  readonly maxAgeDays: number;
  readonly maxEntries?: number;
  readonly owner?: string;
}

const RETENTION_RULES: ReadonlyArray<RetentionRule> = [
  { prefix: "sent-item:", maxAgeDays: 30, maxEntries: 256 },
  { prefix: "draft-item:", maxAgeDays: 30, maxEntries: 128 },
  // Mail bodies are most of the cache; the background sync reads the inbox's newest again.
  { prefix: "mail:thread:", maxAgeDays: 14, maxEntries: 30, owner: "mail:account" },
  { prefix: "mail:list:", maxAgeDays: 30, maxEntries: 100, owner: "mail:account" },
  // One per team viewed; each holds a few hundred feed rows.
  { prefix: "query:team-feed:", maxAgeDays: 14, maxEntries: 20 },
  // Tiny, and rewritten only when they change.
  { prefix: "seen:", maxAgeDays: 365 },
  { prefix: "mail:account", maxAgeDays: 365 },
  // Single entries refreshed whenever their section loads: calendar, query:*, slack:*, people:*.
  { prefix: "", maxAgeDays: 30 },
];

const DAY_MS = 86_400_000;

export function retentionRule(key: string): RetentionRule {
  return RETENTION_RULES.find((rule) => key.startsWith(rule.prefix)) ?? RETENTION_RULES.at(-1)!;
}

/** Keys over their prefix's cap, oldest first out. */
export function overCap(rule: RetentionRule, entries: ReadonlyMap<string, { savedAt: number }>) {
  if (rule.maxEntries === undefined) return [];
  return [...entries]
    .filter(([key]) => retentionRule(key) === rule)
    .toSorted(([, left], [, right]) => right.savedAt - left.savedAt)
    .slice(rule.maxEntries)
    .map(([key]) => key);
}

/** Keys to drop at startup: not written for too long, another account's, or over a cap. */
export function expiredKeys(
  entries: ReadonlyMap<string, { readonly savedAt: number; readonly value: unknown }>,
  now: number,
): string[] {
  const expired = new Set<string>();
  for (const [key, entry] of entries) {
    const rule = retentionRule(key);
    const owner = rule.owner === undefined ? undefined : entries.get(rule.owner)?.value;
    if (
      now - entry.savedAt > rule.maxAgeDays * DAY_MS ||
      (typeof owner === "string" && !key.startsWith(`${rule.prefix}${owner}:`))
    ) {
      expired.add(key);
    }
  }
  const kept = new Map([...entries].filter(([key]) => !expired.has(key)));
  for (const rule of RETENTION_RULES) for (const key of overCap(rule, kept)) expired.add(key);
  return [...expired];
}
