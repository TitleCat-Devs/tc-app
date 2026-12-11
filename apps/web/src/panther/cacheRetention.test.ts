import { describe, expect, it } from "vite-plus/test";

import { expiredKeys } from "./cacheRetention";

const DAY = 86_400_000;
const NOW = 1_000 * DAY;

const at = (daysAgo: number, value: unknown = null) => ({ savedAt: NOW - daysAgo * DAY, value });

describe("expiredKeys", () => {
  it("drops entries older than their prefix allows", () => {
    const entries = new Map([
      ["mail:account", at(200, "me@example.com")],
      ["mail:thread:me@example.com:a", at(15)],
      ["mail:thread:me@example.com:b", at(13)],
      ["query:home-attention", at(31)],
      ["seen:home", at(200)],
    ]);
    expect(expiredKeys(entries, NOW).toSorted()).toEqual([
      "mail:thread:me@example.com:a",
      "query:home-attention",
    ]);
  });

  it("drops mail cached for another account", () => {
    const entries = new Map([
      ["mail:account", at(1, "me@example.com")],
      ["mail:list:me@example.com:inbox", at(1)],
      ["mail:list:old@example.com:inbox", at(1)],
      ["mail:thread:old@example.com:a", at(1)],
    ]);
    expect(expiredKeys(entries, NOW).toSorted()).toEqual([
      "mail:list:old@example.com:inbox",
      "mail:thread:old@example.com:a",
    ]);
  });

  it("keeps only the newest entries under a capped prefix", () => {
    const entries = new Map(
      Array.from(
        { length: 23 },
        (_, index) => [`query:team-feed:${index}`, at(index / 10)] as const,
      ),
    );
    expect(expiredKeys(entries, NOW).toSorted()).toEqual([
      "query:team-feed:20",
      "query:team-feed:21",
      "query:team-feed:22",
    ]);
  });
});
