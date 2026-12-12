import { describe, expect, it } from "vite-plus/test";

import type { ItemSession } from "./itemSessionsApi";
import { presenceSummary, sessionDisplay, visibleItemSessions } from "./presenceDisplay";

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
  it("uses only approved checkpoint titles and never treats a handover as a local thread", () => {
    const shared = {
      sharedSessionId: `panther:${"f".repeat(32)}`,
      checkpointTitle: "Reconcile payment",
    };
    expect(sessionDisplay(session(shared))).toMatchObject({
      checkpointId: shared.sharedSessionId,
      title: shared.checkpointTitle,
      statusLabel: "Working",
      thread: null,
    });
    expect(sessionDisplay(session({ ...shared, mine: true, transferred: true }))).toMatchObject({
      title: shared.checkpointTitle,
      statusLabel: "Handover accepted",
      status: "idle",
      thread: null,
    });
    expect(sessionDisplay(session({ ...shared, private: true }))).toMatchObject({
      title: "Private session",
      checkpointId: null,
      thread: null,
    });
    for (const sharedSessionId of ["", "panther:bad", `archive:${"a".repeat(64)}`]) {
      expect(sessionDisplay(session({ ...shared, sharedSessionId }))).toMatchObject({
        title: "Linked thread",
        checkpointId: null,
        thread: null,
      });
    }
    expect(sessionDisplay(session({ mine: true, environmentId: null })).thread).toBeNull();
  });

  it("opens a teammate’s public conversation only while the link is shared", () => {
    const link = {
      publicThreadId: "thread:" + "b".repeat(32),
      publicThreadTitle: "Check email visibility",
    };
    expect(sessionDisplay(session(link))).toMatchObject({
      publicThreadId: link.publicThreadId,
      title: link.publicThreadTitle,
      thread: null,
    });
    expect(sessionDisplay(session({ ...link, private: true }))).toMatchObject({
      publicThreadId: null,
      hidden: true,
    });
    expect(sessionDisplay(session({ ...link, transferred: true })).publicThreadId).toBeNull();
    expect(
      sessionDisplay(session({ ...link, publicThreadId: "thread:bad" })).publicThreadId,
    ).toBeNull();
  });

  it("prioritizes live investigations, then recent idle links, without exposing private markers", () => {
    const older = session({ status: "idle" });
    const recent = session({ status: "idle", updatedAt: "2026-12-11T09:00:00Z" });
    const working = session({ status: "working" });
    const waiting = session({ status: "needs-you", updatedAt: "2026-12-10T11:00:00Z" });
    const hidden = session({ private: true, mine: true });
    expect(visibleItemSessions([older, recent, hidden, working, waiting])).toEqual([
      waiting,
      working,
      recent,
      older,
    ]);
  });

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
