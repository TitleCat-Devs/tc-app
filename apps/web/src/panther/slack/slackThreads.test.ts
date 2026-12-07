import { describe, expect, it } from "vite-plus/test";

import type { SearchMatch, SlackMessage, SlackUser } from "./slackApi";
import {
  threadParticipants,
  threadReadTs,
  threadsFromReplies,
  unreadReplies,
} from "./slackThreads";

const reply = (ts: string, thread: string): SearchMatch => ({
  ts,
  channel: { id: "C1", name: "general" },
  permalink: `https://x.slack.com/archives/C1/p${ts.replace(".", "")}?thread_ts=${thread}`,
});

const message = (ts: string, user: string, extra: Partial<SlackMessage> = {}) =>
  ({ ts, user, ...extra }) as SlackMessage;

describe("threadsFromReplies", () => {
  it("keeps one entry per thread with your newest reply", () => {
    const threads = threadsFromReplies([
      reply("30.0", "10.0"),
      reply("20.0", "10.0"),
      reply("25.0", "15.0"),
    ]);
    expect(threads.map((thread) => [thread.key, thread.myLatestTs])).toEqual([
      ["C1/10.0", "30.0"],
      ["C1/15.0", "25.0"],
    ]);
  });
});

describe("thread read state", () => {
  const thread = [
    message("10.0", "ana", { reply_users: ["me", "bo"] }),
    message("11.0", "me"),
    message("12.0", "bo"),
    message("13.0", "ana"),
  ];

  it("counts others' replies after your own newest reply", () => {
    const read = threadReadTs(thread, "me", undefined);
    expect(read).toBe("11.0");
    expect(unreadReplies(thread, "me", read)).toBe(2);
  });

  it("uses the later of the local mark and Slack's cursor", () => {
    expect(threadReadTs(thread, "me", "12.0")).toBe("12.0");
    const withCursor = [{ ...thread[0]!, last_read: "13.0" } as SlackMessage, ...thread.slice(1)];
    expect(unreadReplies(withCursor, "me", threadReadTs(withCursor, "me", "12.0"))).toBe(0);
  });
});

describe("threadParticipants", () => {
  const users = new Map(
    ["ana", "bo", "cy", "di"].map((id) => [id, { id, name: id, real_name: id } as SlackUser]),
  );

  it("names the others, then you", () => {
    expect(threadParticipants([message("1.0", "ana")], users, "me")).toBe("ana and you");
    expect(
      threadParticipants(
        [message("1.0", "ana", { reply_users: ["bo", "cy", "di", "me"] })],
        users,
        "me",
      ),
    ).toBe("ana, bo, 2 others and you");
  });
});
