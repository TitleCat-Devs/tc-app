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
  const privateId = "slack:C2:1712345678.000100";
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
    original,
    employee,
    { ...original, mine: false, sharedSessionId: checkpointId },
    { ...original, private: true },
  ];
  using read = vi.spyOn(sessions, "readItemSessions").mockReturnValue(rows);
  using unlink = vi.spyOn(sessions, "unlinkItemsFromSession").mockImplementation(() => {});
  using _signedIn = vi.spyOn(auth, "isTitlecatSignedIn").mockReturnValue(true);
  using _directory = vi.spyOn(slack, "readSlackDirectory").mockReturnValue({
    verified: true,
    identity: {
      team_id: "T1",
      user_id: "U1",
      team: "Work",
      user: "ana",
      url: "https://work.slack.com",
    },
    conversationsById: new Map([
      ["C1", { id: "C1", is_private: false }],
      ["C2", { id: "C2", is_private: true }],
    ]),
    users: new Map(),
    bots: new Map(),
    conversations: [],
  });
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
    ipc("panther:slack-visible", { keys: [itemId, privateId] });
    pushSlackPresence(undefined);
    const items = send.mock.calls[0]![1].items as Record<string, Array<{ badgeId: string }>>;
    expect(Object.keys(items)).toEqual([itemId]);
    expect(items[itemId]).toMatchObject([
      { action: "thread" },
      { action: "public", title: "Check orders" },
      { action: "checkpoint" },
    ]);
    expect(JSON.stringify(items)).not.toMatch(/environmentId|threadId|thread:|panther:/);
    const [mine, theirs, shared] = items[itemId]!;
    const visit = (badgeId: string) => ipc("panther:slack-open-session", { itemId, badgeId });
    ipc("panther:slack-open-session", { itemId, environmentId: "other", threadId: "unpublished" });
    ipc("panther:slack-unlink-session", { itemId, badgeId: theirs!.badgeId });
    visit("fabricated");
    expect(open).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
    visit(mine!.badgeId);
    visit(theirs!.badgeId);
    visit(shared!.badgeId);
    expect(open.mock.calls.map(([target]) => target)).toEqual([
      { kind: "thread", ref: { environmentId: "local", threadId: "original" } },
      { kind: "public", sessionId: publicId },
      { kind: "checkpoint", sessionId: checkpointId },
    ]);
    ipc("panther:slack-unlink-session", { itemId, badgeId: mine!.badgeId });
    expect(unlink).toHaveBeenCalledWith({ environmentId: "local", threadId: "original" }, [itemId]);
    read.mockReturnValue([original]);
    visit(theirs!.badgeId);
    getURL.mockReturnValue("https://app.slack.com/client/T2/C1");
    visit(mine!.badgeId);
    getURL.mockReturnValue("https://app.slack.com/client/T1/C1");
    ipc("panther:slack-visible", { keys: [] });
    visit(mine!.badgeId);
    expect(open).toHaveBeenCalledTimes(3);
  } finally {
    stop();
    forgetPantherWebview("slack");
  }
});
