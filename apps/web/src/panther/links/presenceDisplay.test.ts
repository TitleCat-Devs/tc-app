import { describe, expect, it } from "vite-plus/test";

import type { ItemSession } from "./itemSessionsApi";
import { presenceSummary, sessionDisplay } from "./presenceDisplay";

const session = (overrides: Partial<ItemSession>): ItemSession => ({
  owner: "ana@titlecat.com",
  ownerName: "Ana Lee",
  mine: false,
  private: false,
  status: "working",
  updatedAt: "2026-12-10T10:00:00Z",
  title: "Draft the renewal reply",
  environmentId: "env",
  threadId: "thread",
  items: [],
  ...overrides,
});

describe("sessionDisplay", () => {
  it("shows only that a teammate is on it for their private session, never yours", () => {
    const theirs = sessionDisplay(
      session({ private: true, title: null, environmentId: null, threadId: null }),
    );
    expect(theirs).toMatchObject({ title: "Private session", hidden: true, thread: null });
    const yours = sessionDisplay(session({ mine: true, private: true }));
    expect(yours).toMatchObject({
      name: "You",
      title: "Draft the renewal reply",
      hidden: false,
      thread: { environmentId: "env", threadId: "thread" },
    });
    expect(presenceSummary([session({}), session({ mine: true, owner: "me@titlecat.com" })])).toBe(
      "You and Ana Lee are on this",
    );
  });
});
