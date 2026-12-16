import { expect, it, vi } from "vite-plus/test";

import type { ItemSession } from "../links/itemSessionsApi";
import * as sessions from "../links/itemSessionsStore";
import * as slack from "../slack/slackStore";
import * as auth from "../titlecat/titlecatAdmin";
import {
  attachPantherWebviewElement,
  forgetPantherWebview,
  handleSlackWebviewIpcMessage as ipc,
  notifyPantherWebviewDomReady,
  pushSlackPresence,
  registerSlackActionHandlers,
  updateSlackNotifications,
  usePantherWebviewStore,
  type PantherWebviewElement,
} from "./pantherWebviewStore";

vi.mock("../../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));

it("only opens a current visible badge and only unlinks an original thread owned by the viewer", () => {
  const itemId = "slack:C1:1712345678.000100";
  const nextId = "slack:C1:1712345680.000200";
  const privateId = "slack:C2:1712345678.000100";
  const dm = "slack:D1:1712345678.000100";
  const publicId = `thread:${"a".repeat(32)}`;
  const checkpointId = `panther:${"b".repeat(32)}`;
  const original: ItemSession = {
    owner: "ana@example.test",
    ownerName: "Ana",
    mine: true,
    private: false,
    title: "Orders",
    status: "idle",
    updatedAt: "2026-03-04T12:34:56Z",
    environmentId: "local",
    threadId: "original",
    items: [{ id: itemId, kind: "slack-message", title: "Message" }],
  };
  const employee = {
    ...original,
    mine: false,
    publicThreadId: publicId,
    publicThreadTitle: "Check orders",
  };
  const rows = [
    { ...original, publicThreadId: publicId },
    employee,
    { ...original, mine: false, sharedSessionId: checkpointId },
    { ...original, private: true },
    { ...original, mine: false },
  ];
  const authorized = {
    ...employee,
    settled: true,
    items: [privateId, dm].map((id) => ({ id, kind: "slack-message", title: "Slack message" })),
  };
  const nextEmployee = {
    ...employee,
    items: [{ id: nextId, kind: "slack-message", title: "Slack message" }],
  };
  using read = vi.spyOn(sessions, "readItemSessions").mockImplementation((id) => {
    if (id === privateId || id === dm) return [authorized];
    if (id === nextId)
      return [nextEmployee, { ...nextEmployee, publicThreadId: `thread:${"c".repeat(32)}` }];
    return rows;
  });
  using unlink = vi.spyOn(sessions, "unlinkItemsFromSession").mockImplementation(() => {});
  using _signedIn = vi.spyOn(auth, "isTitlecatSignedIn").mockReturnValue(true);
  using verified = vi.spyOn(slack, "readVerifiedSlackTeam").mockReturnValue(null);
  const send = vi.fn();
  const getURL = vi.fn(() => "https://app.slack.com/client/T1/C1");
  const open = vi.fn();
  const stop = registerSlackActionHandlers(
    { onAsk: vi.fn(), onOpenSession: open, showSessions: true },
    true,
  );
  attachPantherWebviewElement("slack", { getURL, send } as unknown as PantherWebviewElement);
  notifyPantherWebviewDomReady("slack");
  try {
    updateSlackNotifications("(2) Private sender | Work - Slack");
    expect(usePantherWebviewStore.getState().unreadSlackTeam).toBe("T1");
    expect(JSON.stringify(usePantherWebviewStore.getState())).not.toContain("Private sender");
    updateSlackNotifications("Channel | Work - Slack");
    expect(usePantherWebviewStore.getState().unreadSlackTeam).toBeNull();
    ipc("panther:slack-context", { teamId: "T2" });
    ipc("panther:slack-visible", { teamId: "T2", channelId: "C1", keys: [itemId] });
    expect(usePantherWebviewStore.getState().slackVisibleKeys).toEqual([]);
    ipc("panther:slack-visible", {
      teamId: "T1",
      channelId: "C1",
      keys: [itemId, nextId, privateId, dm, "slack:G1:1712345678.000100", "slack:D1"],
    });
    pushSlackPresence(undefined);
    expect(send).not.toHaveBeenCalled();
    verified.mockReturnValue("T1");
    pushSlackPresence(undefined);
    expect(send.mock.calls[0]?.[1]).toMatchObject({ teamId: "T1", channelId: "C1" });
    const items = send.mock.calls[0]![1].items as Record<string, Array<{ badgeId: string }>>;
    expect(Object.keys(items)).toEqual([itemId, nextId, privateId, dm]);
    expect(items[dm]).toMatchObject([{ action: "public", status: "done", statusLabel: "Done" }]);
    expect(items[privateId]).toMatchObject([{ action: "public" }]);
    expect(items[itemId]).toMatchObject([
      { action: "thread" },
      { action: "public", statusLabel: "" },
      { action: "checkpoint" },
    ]);
    expect(JSON.stringify(items)).not.toMatch(
      /environmentId|threadId|thread:|panther:|orders|title/i,
    );
    const previousRead = read.getMockImplementation()!;
    read.mockImplementation((id) => previousRead(id).map((row) => ({ ...row })));
    pushSlackPresence(undefined);
    expect(send).toHaveBeenCalledTimes(1);
    const [mine, theirs, shared] = items[itemId]!;
    expect(items[nextId]![0]!.badgeId).toBe(theirs!.badgeId);
    expect(items[nextId]![1]!.badgeId).not.toBe(theirs!.badgeId);
    const visit = (badgeId: string) => ipc("panther:slack-open-session", { itemId, badgeId });
    ipc("panther:slack-open-session", { itemId, environmentId: "other", threadId: "unpublished" });
    ipc("panther:slack-unlink-session", { itemId, badgeId: theirs!.badgeId });
    visit("fabricated");
    expect(open).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
    visit(mine!.badgeId);
    visit(theirs!.badgeId);
    visit(shared!.badgeId);
    ipc("panther:slack-open-session", { itemId: dm, badgeId: items[dm]![0]!.badgeId });
    expect(open.mock.calls.map(([target]) => target)).toEqual([
      {
        kind: "thread",
        ref: { environmentId: "local", threadId: "original" },
        fallbackId: publicId,
      },
      { kind: "public", sessionId: publicId },
      { kind: "checkpoint", sessionId: checkpointId },
      { kind: "public", sessionId: publicId },
    ]);
    ipc("panther:slack-unlink-session", { itemId, badgeId: mine!.badgeId });
    expect(unlink).toHaveBeenCalledWith({ environmentId: "local", threadId: "original" }, [itemId]);
    verified.mockReturnValue(null);
    visit(theirs!.badgeId);
    pushSlackPresence(undefined);
    expect(send.mock.calls.at(-1)?.[1].items).toEqual({});
    verified.mockReturnValue("T1");
    pushSlackPresence(undefined);
    read.mockReturnValue([original]);
    visit(theirs!.badgeId);
    getURL.mockReturnValue("https://app.slack.com/client/T2/C1");
    visit(mine!.badgeId);
    getURL.mockReturnValue("https://app.slack.com/client/T1/C1");
    ipc("panther:slack-visible", { teamId: "T1", channelId: "C1", keys: [] });
    visit(mine!.badgeId);
    expect(open).toHaveBeenCalledTimes(4);
  } finally {
    stop();
    forgetPantherWebview("slack");
  }
});
