import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, OrchestrationV2GetTurnItemResult, ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { AtomRegistry } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "../../lib/storage";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import { readTeamThread } from "./readLiveThread";
import {
  canAcceptHandover,
  estimateFreshTokens,
  groupCursorLines,
  latestSessionExchange,
  parseSessionFilters,
  readSessionPage,
  refreshedTranscript,
  sameDraftSession,
  sameLatestExchange,
  sessionContext,
  sessionExcerpt,
  sessionSearch,
  sessionTitle,
  withHandoverTemplate,
  withoutHandoverTemplate,
} from "./teamSessions";
import {
  acceptHandover,
  askSessionOwner,
  declineHandover,
  followTeamSession,
  listTeamQuestions,
  listTeamSessions,
  MAX_CHECKPOINT,
  publishCheckpoint,
  readTeamQuestions,
  readTeamSession,
  respondToTeamQuestion,
  revokeTeamSession,
  sessionSource,
  type TeamQuestion,
  type TeamSession,
} from "./teamSessionsApi";

const encodeDetail = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2GetTurnItemResult));
const owner = "lee@example.test";
const teammate = "sam@example.test";
const native: TeamSession = {
  source: "panther",
  id: `panther:${"a".repeat(32)}`,
  tool: "panther",
  owner,
  author: owner,
  title: "Investigate the delayed order",
  status: "working",
  updatedAt: "2026-10-12T12:00:00Z",
  mine: true,
  canRevoke: true,
  following: false,
  offeredTo: null,
  indexing: false,
  messageCount: 1,
  version: 3,
};
const archive: TeamSession = {
  ...native,
  source: "archive",
  id: `archive:${"b".repeat(64)}`,
  tool: "codex",
  canRevoke: false,
  status: "idle",
  version: 0,
};
const thread: TeamSession = {
  ...native,
  source: "thread",
  id: `thread:${"c".repeat(32)}`,
  tool: "panther",
  completed: false,
  omitted: 8,
  canRevoke: false,
};
const request = {
  title: native.title,
  requestId: "824fe000-fa36-42fa-8c14-429db164ba6a",
  threadRef: {
    environmentId: EnvironmentId.make("environment-a"),
    threadId: ThreadId.make("thread-b"),
    transcript: "local only",
  },
};
const update = {
  reviewed: true,
  checkpoint: "The next step is to check the queue.",
  offerTo: null,
};
const passage = {
  role: "assistant" as const,
  id: "2000000",
  timestamp: null,
  truncated: false,
  text: "The order was delayed.",
};
const question: TeamQuestion = {
  id: `question:${"f".repeat(32)}`,
  sessionId: native.id,
  sessionVersion: native.version,
  title: native.title,
  owner,
  asker: teammate,
  question: "Was the notification delivered?",
  answer: null,
  status: "open",
  createdAt: native.updatedAt,
  updatedAt: native.updatedAt,
  unread: false,
  version: 1,
};

function respond(...responses: ReadonlyArray<unknown>) {
  const calls: Array<{ operation: string; body: unknown }> = [];
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    calls.push({
      operation: input.pathname.split("/").at(-1) ?? "",
      body: JSON.parse(String(init.body)),
    });
    return Response.json(responses[calls.length - 1] ?? {});
  });
  return calls;
}

beforeEach(() => {
  const storage = createMemoryStorage();
  storage.setItem(
    "panther:titlecat-auth",
    JSON.stringify({ clientId: "test", accessToken: "test" }),
  );
  vi.stubGlobal("localStorage", storage);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Team sessions", () => {
  it("reads archived tool details and final command output only for the published revision", async () => {
    const { threadId, visibleTurnItems } = makeStreamingTimelineFixture();
    const tool = visibleTurnItems[4]!.item;
    const command = visibleTurnItems[1]!.item;
    const lifetime = new AbortController();
    const invalidated = vi.fn();
    const reader = readTeamThread(thread.id, lifetime.signal, invalidated, 12);
    vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
      const { id, version, op, target } = JSON.parse(String(init.body));
      if (
        !new URL(input).pathname.endsWith("/thread-archive/read") ||
        id !== thread.id ||
        Number(version) !== 12 ||
        new Headers(init.headers).get("Authorization") !== "Bearer test"
      )
        return new Response(null, { status: 403 });
      if (op === "item" && target === tool.id) return Response.json(encodeDetail({ item: tool }));
      if (op === "command" && target === command.id)
        return new Response(
          JSON.stringify({
            kind: "replace",
            text: "Result: 100%",
            running: false,
            truncated: false,
          }) + "\n",
        );
      return new Response(null, { status: 409 });
    });
    const registry = AtomRegistry.make();
    try {
      const detail = reader.source.detail({ threadId, itemId: tool.id, revision: "12" });
      const output = reader.source.commandOutput!({ threadId, itemId: command.id });
      expect(await executeAtomQuery(registry, detail)).toMatchObject({
        value: { item: { id: tool.id, output: "Contents" } },
      });
      expect(await executeAtomQuery(registry, output)).toMatchObject({
        value: { output: { text: "Result: 100%" }, running: false },
      });
      expect(invalidated).not.toHaveBeenCalled();
      await expect(reader.attachment("stale", lifetime.signal)).rejects.toThrow();
      expect(invalidated).toHaveBeenCalledTimes(1);
    } finally {
      lifetime.abort();
      registry.dispose();
    }
  });

  it("keeps loaded history only when the author has appended without removing or editing text", () => {
    const previous = {
      viewer: teammate,
      session: { ...thread, messageCount: 3, historyVersion: 2 },
      messages: ["8", "9", "10"].map((id) => ({ ...passage, id })),
      nextCursor: null,
      checkpoint: null,
    };
    const page = {
      ...previous,
      session: { ...previous.session, messageCount: 4, version: thread.version + 1 },
      messages: ["10", "11"].map((id) => ({ ...passage, id })),
      nextCursor: 9,
    };
    expect(refreshedTranscript(previous, page).messages.map((message) => message.id)).toEqual([
      "8",
      "9",
      "10",
      "11",
    ]);
    const edited = { ...page, session: { ...page.session, historyVersion: 3 } };
    expect(refreshedTranscript(previous, edited)).toBe(edited);
    const replaced = {
      ...previous,
      session: { ...previous.session, historyVersion: 3 },
      messages: page.messages.slice(0, 1),
    };
    expect(refreshedTranscript(previous, replaced)).toBe(replaced);
    const changed = { ...previous, messages: [{ ...passage, id: "10", text: "Updated" }] };
    expect(refreshedTranscript(previous, changed)).toBe(changed);
    const gap = { ...page, messages: [{ ...passage, id: "14" }] };
    expect(refreshedTranscript(previous, gap)).toBe(gap);
    const switched = { ...page, viewer: owner };
    expect(refreshedTranscript(previous, switched)).toBe(switched);
  });

  it("reassembles untimed lines of Cursor code without crossing a missing line or speaker change", () => {
    const fence = "~".repeat(3);
    const messages = [fence + "text", "<pending>", fence, "", "After"].map((text, index) => ({
      ...passage,
      id: String(index),
      text,
    }));
    const reply = { ...passage, role: "user" as const };
    expect(
      groupCursorLines({ ...archive, tool: "cursor" }, [...messages, reply]).map(
        (message) => message.text,
      ),
    ).toEqual([fence + "text\n<pending>\n" + fence, "", "After", reply.text]);
    expect(groupCursorLines(archive, messages)).toBe(messages);
  });

  it("reads public threads from Panther, keeping local references and unselected messages out of drafts", async () => {
    const mine = { ...thread, environmentId: "private-machine", threadId: "local-thread" };
    const shared = {
      ...thread,
      id: `thread:${"d".repeat(32)}`,
      owner: teammate,
      author: teammate,
      title: "[private] Deed 2026023145987",
      mine: false,
    };
    const page = {
      session: mine,
      viewer: owner,
      messages: [
        { ...passage, id: "1", role: "user", text: "Earlier prompt" },
        { ...passage, id: "2", role: "user", text: "What happened?" },
        passage,
      ],
      checkpoint: null,
      nextCursor: null,
    };
    const calls = respond(
      {
        sessions: [mine, shared],
        owners: [owner, teammate],
        total: 2,
        viewer: owner,
        nextCursor: null,
      },
      page,
      { ok: true },
    );
    const filters = parseSessionFilters(new URLSearchParams({ session: thread.id, view: "live" }));
    expect(filters.source).toBe("panther");
    const search = await listTeamSessions({ ...sessionSearch(filters, 0), source: "thread" });
    expect(search.sessions).toEqual([mine, shared]);
    const latest = await readSessionPage(thread.id, "latest");
    await followTeamSession(shared);
    expect(calls.map((entry) => entry.body)).toEqual([
      { source: "thread", live: true, limit: 30, cursor: 0 },
      { id: thread.id, latest: true, limit: 20 },
      { id: shared.id, following: true },
    ]);
    const object = sessionContext(latest.session, latestSessionExchange(latest.messages).body);
    expect(object.body).toBe("User: What happened?\n\nAssistant: The order was delayed.");
    expect(object.url).toBe(`/sessions?session=${encodeURIComponent(thread.id)}`);
    expect(JSON.stringify(object)).not.toMatch(/private-machine|local-thread|Earlier prompt/);
    expect(sameDraftSession(latest, { ...latest, viewer: teammate })).toBe(false);
    expect(sameLatestExchange(latest, { ...latest, session: { ...mine, omitted: 9 } })).toBe(false);
  });

  it("reads literal markers, deed numbers and future timestamps but rejects mismatched author references", async () => {
    const title = "[private] Deed 2026023145987";
    const reply = {
      ...passage,
      id: "2",
      timestamp: "2999-01-01T00:00:00Z",
      text: "[PRIVATE] See Earlier review for deed 2026023145987.",
    };
    const page = {
      session: { ...thread, title },
      viewer: owner,
      messages: [reply],
      checkpoint: null,
      nextCursor: null,
    };
    const calls = respond(
      page,
      { ...page, viewer: teammate },
      { ...page, viewer: teammate, session: { ...thread, mine: false, threadId: "hidden" } },
    );
    expect(sessionSource(thread.id)).toBe("thread");
    expect(sessionSource(`thread:${"C".repeat(32)}`)).toBeNull();
    await expect(readTeamSession(thread.id + "0", 0)).rejects.toThrow("verify");
    const latest = await readSessionPage(thread.id, { endingAt: "latest" });
    expect(sessionTitle(latest.session)).toBe(title);
    expect(latest.messages).toEqual([reply]);
    expect(
      sessionContext(latest.session, latestSessionExchange(latest.messages).body),
    ).toMatchObject({
      title,
      body: "Assistant: " + reply.text,
    });
    await expect(readSessionPage(thread.id, "latest")).rejects.toThrow("verify");
    await expect(readSessionPage(thread.id, 0)).rejects.toThrow("verify");
    await expect(publishCheckpoint({ session: thread }, update)).rejects.toThrow();
    await expect(revokeTeamSession({ ...thread, canRevoke: true })).rejects.toThrow();
    expect(calls.map((entry) => entry.operation)).toEqual(["read", "read", "read"]);
  });

  it("keeps archive searches and byte cursors separate from live sessions, even when jumping to the end", async () => {
    const page = {
      session: archive,
      checkpoint: null,
      messages: [passage],
      nextCursor: null,
      viewer: owner,
    };
    const calls = respond(
      {
        sessions: [archive],
        total: 1,
        owners: [owner],
        nextCursor: null,
        viewer: owner,
      },
      { ...page, nextCursor: 9_543_210 },
      page,
      page,
    );
    const filters = parseSessionFilters(new URLSearchParams("source=codex&view=live&q=delayed"));
    await listTeamSessions(sessionSearch(filters, 0));
    const first = await readTeamSession(archive.id, 0);
    await readTeamSession(archive.id, first.nextCursor!);
    await readTeamSession(archive.id, "latest");
    expect(calls.map((entry) => entry.body)).toEqual([
      { source: "archive", tool: "codex", query: "delayed", limit: 30, cursor: 0 },
      { id: archive.id, cursor: 0, limit: 20 },
      { id: archive.id, cursor: 9_543_210, limit: 20 },
      { id: archive.id, latest: true, limit: 20 },
    ]);
  });

  it("drops raw context, refuses a mismatched session and keeps rejected transcript data out of errors", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-01T10:00:00Z") });
    const user = { ...passage, id: "1", role: "user", text: "Earlier prompt" };
    const page = {
      session: { ...archive, nativeId: "hidden" },
      checkpoint: null,
      messages: [{ ...passage, tool: "hidden", attachments: ["hidden"] }],
      privateContext: "hidden",
      nextCursor: null,
      viewer: owner,
    };
    respond(
      page,
      page,
      { ...page, messages: [{ ...passage, role: "tool", text: "hidden" }] },
      {
        ...page,
        messages: [
          { ...user, timestamp: "2026-11-01T10:00:30Z" },
          { ...user, id: "2", text: "[PRIVATE] hidden" },
          { ...passage, timestamp: "2999-01-01T00:00:00Z", text: "Future reply" },
        ],
      },
    );
    const data = await readTeamSession(archive.id, 0);
    expect(JSON.stringify(data)).not.toContain("hidden");
    await expect(readTeamSession(native.id, 0)).rejects.toThrow("verify");
    await expect(readSessionPage(archive.id, "latest")).rejects.toThrow(
      /^Panther couldn’t verify the team session\. Refresh and try again\.$/,
    );
    const latest = await readSessionPage(archive.id, "latest");
    expect(JSON.stringify(latest)).not.toMatch(/hidden|Future reply/);
    expect(latest.messages[0]?.text).toBe("Earlier prompt");
    expect(latestSessionExchange(latest.messages).body).toBe("");
  });

  it("keeps unreviewed content, credentials and private markers off the network", async () => {
    const calls = respond();
    await expect(publishCheckpoint(request, { ...update, reviewed: false })).rejects.toThrow();
    await expect(
      publishCheckpoint({ ...request, title: "[PRIVATE] order" }, update),
    ).rejects.toThrow();
    await expect(
      publishCheckpoint(request, { ...update, checkpoint: "[private] order" }),
    ).rejects.toThrow();
    await expect(
      publishCheckpoint({ session: native }, { ...update, checkpoint: "api_key = sensitive" }),
    ).rejects.toThrow();
    await expect(
      publishCheckpoint({ ...request, title: "grn_" + "synthetic-".repeat(4) }, update),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it("sends a reviewed snapshot without any extra thread or payload fields and binds revisions to their version", async () => {
    const calls = respond({ session: native }, { session: native });
    const fields = { ...update, transcript: "hidden" };
    await publishCheckpoint(request, fields);
    await publishCheckpoint({ session: native }, { ...fields, offerTo: teammate });
    expect(calls).toEqual([
      {
        operation: "share",
        body: {
          ...update,
          title: native.title,
          requestId: request.requestId,
          environmentId: "environment-a",
          threadId: "thread-b",
        },
      },
      { operation: "update", body: { ...update, id: native.id, version: 3, offerTo: teammate } },
    ]);
  });

  it("limits takeover to the exact recipient and keeps archive sessions read-only", async () => {
    const offered = { ...native, offeredTo: teammate, mine: false, canRevoke: false };
    const calls = respond(
      {
        session: { ...native, owner: teammate },
        viewer: teammate,
        checkpoint: update.checkpoint,
        messages: [passage],
      },
      { ok: true },
    );
    expect(canAcceptHandover(offered, teammate)).toBe(true);
    await expect(acceptHandover(offered, "outsider@example.test")).rejects.toThrow();
    await expect(declineHandover(offered, "outsider@example.test")).rejects.toThrow();
    await expect(publishCheckpoint({ session: offered }, update)).rejects.toThrow();
    await expect(publishCheckpoint({ session: archive }, update)).rejects.toThrow();
    await expect(revokeTeamSession(offered)).rejects.toThrow();
    const accepted = await acceptHandover(offered, teammate);
    expect(accepted.session.owner).toBe(teammate);
    expect(accepted.checkpoint).toBe(update.checkpoint);
    expect(accepted).not.toHaveProperty("messages");
    await declineHandover({ ...offered, version: 9 }, teammate);
    expect(calls).toEqual([
      { operation: "takeover", body: { id: native.id, version: 3 } },
      { operation: "decline", body: { id: native.id, version: 9 } },
    ]);
  });

  it("caps fresh context, flags clipped archive messages and attaches only edited text and a scoped source link", () => {
    const text = "a".repeat(MAX_CHECKPOINT) + " never attach the rest";
    const excerpt = sessionExcerpt({ ...passage, text });
    expect(excerpt.truncated).toBe(true);
    expect(excerpt.body).toHaveLength(MAX_CHECKPOINT);
    const source = { ...archive, threadId: "hidden", providerSession: "hidden", transcript: text };
    const object = sessionContext(source, "Edited excerpt");
    expect(object.body).toBe("Edited excerpt");
    expect(object.url).toBe(`/sessions?session=${encodeURIComponent(archive.id)}`);
    expect(JSON.stringify(object)).not.toContain("hidden");
    expect(JSON.stringify(object)).not.toContain("never attach");
    expect(estimateFreshTokens(source, object.body)).toBeLessThan(
      estimateFreshTokens(source, excerpt.body),
    );
    expect(() => sessionContext(source, text)).toThrow();
    expect(() => sessionContext({ ...archive, id: native.id }, object.body)).toThrow();
  });

  it("keeps the last request with its own reply and leaves space for both in a large exchange", () => {
    const user = { ...passage, id: "1", role: "user" as const, text: "Was the order delayed?" };
    const followup = { ...user, id: "3", text: "Did anyone notify the customer?" };
    expect(latestSessionExchange([user, passage, followup])).toEqual({
      body: "User: Did anyone notify the customer?",
      messages: [followup],
      truncated: false,
    });
    expect(latestSessionExchange([{ ...passage, truncated: true }])).toMatchObject({
      body: "Assistant: The order was delayed.",
      truncated: true,
    });
    const long = "More details. ".repeat(10_000);
    const request = { ...user, text: user.text + long };
    const reply = { ...passage, text: passage.text + long };
    const page = {
      session: archive,
      viewer: owner,
      messages: [request, reply],
      nextCursor: null,
      checkpoint: null,
    };
    const huge = latestSessionExchange(page.messages);
    expect(huge.truncated).toBe(true);
    expect(huge.body).toHaveLength(MAX_CHECKPOINT);
    expect(huge.body).toContain("User: Was the order delayed?");
    expect(huge.body).toContain("…\n\nAssistant: The order was delayed.");
    expect(huge.body.endsWith("…")).toBe(true);
    const revised = {
      ...page,
      messages: [request, { ...reply, text: reply.text + "Correction." }],
    };
    expect(latestSessionExchange(revised.messages).body).toBe(huge.body);
    expect(sameLatestExchange(page, revised)).toBe(false);
    expect(sameLatestExchange(page, { ...page, messages: [...page.messages, followup] })).toBe(
      false,
    );
    const fits = latestSessionExchange([user, { ...passage, text: long.slice(0, 7_500) }]);
    expect(fits.truncated).toBe(false);
    expect(fits.body).toBe(`User: ${user.text}\n\nAssistant: ${long.slice(0, 7_500).trim()}`);
  });

  it("removes generated handover headings without erasing earlier notes or new answers", () => {
    const body = "Outcome\nThe invoice is queued.\nEvidence\nLook in sent items.";
    const inserted = withHandoverTemplate(body);
    expect(withoutHandoverTemplate(inserted, body)).toBe(body);
    const filled = inserted
      .replace("Outcome\n\nEvidence", "Do not resend.\n\nEvidence")
      .replace(
        "Actions to verify before retrying\n",
        "Actions to verify before retrying\nCheck first.",
      );
    const restored = withoutHandoverTemplate(filled, body);
    expect(restored.startsWith(body)).toBe(true);
    expect(restored).toContain("Do not resend.");
    expect(restored).toContain("Check first.");
    expect(restored).not.toContain("Actions to verify before retrying");
  });

  it("returns metadata only in Home and rejects private answers from a different conversation or account", async () => {
    const page = { viewer: owner, questions: [question], total: 1, nextCursor: null };
    const calls = respond(
      page,
      page,
      { ...page, viewer: teammate },
      { ...page, questions: [{ ...question, sessionId: `panther:${"1".repeat(32)}` }] },
      { ...page, questions: [{ ...question, id: `question:${"2".repeat(32)}` }] },
      { ...page, questions: [{ ...question, owner: "other@example.test" }] },
    );
    const inbox = await listTeamQuestions();
    expect(inbox.questions[0]).not.toHaveProperty("question");
    expect(inbox.questions[0]).not.toHaveProperty("answer");
    const read = () =>
      readTeamQuestions(native, owner, question.id, 0, new AbortController().signal);
    expect((await read()).questions).toEqual([question]);
    expect(calls[1]?.body).toEqual({ id: native.id, questionId: question.id, cursor: 0, limit: 5 });
    for (let attempt = 0; attempt < 4; attempt++) await expect(read()).rejects.toThrow("verify");
  });

  it("scopes each private question action to the reviewed text, participants and version", async () => {
    const shared = { ...native, mine: false };
    const input = {
      requestId: request.requestId,
      question: question.question,
      reviewed: true,
    };
    const reply = {
      action: "reply" as const,
      answer: "Yes, it was delivered.",
      reviewed: true,
    };
    const replied = {
      ...question,
      status: "answered" as const,
      answer: reply.answer,
      version: 2,
      unread: true,
    };
    const ok = { ok: true };
    const calls = respond({ question }, ok, ok, ok, ok);
    await expect(askSessionOwner(archive, teammate, input)).rejects.toThrow();
    await expect(askSessionOwner(shared, owner, input)).rejects.toThrow();
    await expect(
      askSessionOwner(shared, teammate, { ...input, reviewed: false }),
    ).rejects.toThrow();
    await expect(
      askSessionOwner(shared, teammate, { ...input, question: "[private]" }),
    ).rejects.toThrow();
    await expect(
      askSessionOwner(shared, teammate, { ...input, question: "grn_" + "synthetic-".repeat(4) }),
    ).rejects.toThrow();
    await expect(respondToTeamQuestion(question, teammate, reply)).rejects.toThrow();
    await expect(
      respondToTeamQuestion(question, owner, { ...reply, reviewed: false }),
    ).rejects.toThrow();
    await expect(
      respondToTeamQuestion(question, owner, { ...reply, answer: "api_key = sensitive" }),
    ).rejects.toThrow();
    await expect(respondToTeamQuestion(question, owner, { action: "cancel" })).rejects.toThrow();
    await expect(respondToTeamQuestion(replied, owner, { action: "decline" })).rejects.toThrow();
    await expect(
      respondToTeamQuestion(replied, owner, { action: "acknowledge" }),
    ).rejects.toThrow();
    await expect(
      respondToTeamQuestion({ ...replied, unread: false }, teammate, { action: "acknowledge" }),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
    const askFields = { ...input, transcript: "secret", checkpoint: "local only" };
    const answerFields = { ...reply, transcript: "secret", checkpoint: "local only" };
    await askSessionOwner(shared, teammate, askFields);
    await respondToTeamQuestion(question, owner, answerFields);
    await respondToTeamQuestion(replied, teammate, { action: "acknowledge" });
    await respondToTeamQuestion(question, teammate, { action: "cancel" });
    await respondToTeamQuestion(question, owner, { action: "decline" });
    expect(calls).toEqual([
      { operation: "ask", body: { id: native.id, version: native.version, ...input } },
      { operation: "respond", body: { id: question.id, version: 1, ...reply } },
      { operation: "respond", body: { id: question.id, version: 2, action: "acknowledge" } },
      { operation: "respond", body: { id: question.id, version: 1, action: "cancel" } },
      { operation: "respond", body: { id: question.id, version: 1, action: "decline" } },
    ]);
  });
});
