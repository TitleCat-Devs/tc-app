import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  formatThreadTitleContext,
  threadTitleMessageText,
} from "@t3tools/provider-core/server/threadTitleContext";
import {
  ChatAttachmentId,
  EnvironmentId,
  GranolaAgentRead,
  type GranolaRequest,
  type GranolaResponse,
  OrchestrationMessageContext,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import {
  formatComposerContextReference,
  projectComposerContextForProvider,
} from "@t3tools/shared/composerContextReferences";
import { withoutWorkItemAttachments } from "@t3tools/shared/panther/workItemReferences";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { createMemoryStorage } from "../../lib/storage";
import { randomUUID } from "../../lib/utils";
import * as environments from "../../state/environments";
import { requestPublication } from "../capture/publicThreads";
import { accountChanged } from "../connections/accountChanges";
import * as titlecatMcp from "../connections/titlecatMcp";
import { readAttachedMeeting } from "../granola/granolaAgent";
import { granolaReference } from "../granola/granolaExcerpt";
import * as admin from "../titlecat/titlecatAdmin";
import {
  isPrivateItemSession,
  linkItemsToSession,
  makeItemSessionPrivate,
} from "../links/itemSessionsStore";
import { estimateWorkObjectInput, workObjectRecord } from "../objects/workObject";
import { planWorkItemFiles } from "./workItemFiles";
import {
  attachWorkObjectsToComposer,
  hasPantherDraftContext,
  preparePantherDraftSend,
  readPantherDraftContextRecords,
} from "./pantherComposerContextStore";

vi.mock("../../components/ui/toast", () => ({
  stackedThreadToast: (input: unknown) => input,
  toastManager: { add: vi.fn() },
}));
vi.mock("../links/itemSessionsStore", () => ({
  isPrivateItemSession: vi.fn(() => false),
  linkItemsToSession: vi.fn(),
  makeItemSessionPrivate: vi.fn(),
}));
vi.mock("../capture/publicThreads", () => ({ requestPublication: vi.fn() }));
const session = vi.hoisted(() => {
  const resets = new Set<() => void>();
  let epoch = 0;
  return {
    onTitlecatSessionReset(reset: () => void) {
      resets.add(reset);
      return () => resets.delete(reset);
    },
    titlecatSessionEpoch: () => epoch,
    signOut() {
      epoch++;
      for (const reset of resets) reset();
    },
  };
});
vi.mock("../titlecat/titlecatSession", () => session);

const decodeMeeting = Schema.decodeUnknownSync(GranolaAgentRead);
const decodeContext = Schema.decodeUnknownSync(OrchestrationMessageContext);
const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const source = scopeThreadRef(local, ThreadId.make("source"));
const first = scopeThreadRef(local, ThreadId.make("first"));
const second = scopeThreadRef(local, ThreadId.make("second"));
const company = { kind: "crm-company", id: "company:17", title: "Test company" };
const mail = { kind: "email", id: "email:18", title: "Test message" };

function setup() {
  session.signOut();
  vi.clearAllMocks();
  const target = DraftId.make("draft");
  const store = useComposerDraftStore.getState();
  const projectId = ProjectId.make("project");
  store.clearDraftThread(target);
  store.setProjectDraftThreadId(scopeProjectRef(local, projectId), target, {
    threadId: source.threadId,
  });
  store.clearComposerContent(target);
  const attach = (item = company) => {
    attachWorkObjectsToComposer({
      target,
      threadRef: source,
      objects: [{ ...item, source: "Test", body: "Synthetic evidence" }],
      links: [item],
    });
    return store.getComposerDraft(target)!.prompt;
  };
  return { target, store, projectId, attach };
}

describe("Panther draft context", () => {
  it("drops only the changed account’s unsent evidence, including pending sends", () => {
    const { attach, target } = setup();
    const crm = attach(company);
    const shared = attach({ ...mail, kind: "shared-mail" });
    const withMeeting = attach({ ...mail, kind: "granola-note" });
    const withPersonal = attach(mail);
    const send = preparePantherDraftSend(target, withPersonal, local)!;
    accountChanged("slack");
    expect(send.isCurrent()).toBe(true);
    accountChanged("google");
    expect(send.isCurrent()).toBe(false);
    expect(preparePantherDraftSend(target, withPersonal, local)).toBeNull();
    expect(preparePantherDraftSend(target, withMeeting, local)?.records).toHaveLength(3);
    accountChanged("granola", "rejected");
    expect(preparePantherDraftSend(target, withMeeting, local)).toBeNull();
    expect(preparePantherDraftSend(target, shared, local)?.records).toHaveLength(2);
    expect(preparePantherDraftSend(target, crm, local)?.records).toHaveLength(1);
  });

  it("pins evidence to the source draft and machine even when the draft is rerouted in place", () => {
    const { attach, target, store, projectId } = setup();
    const text = attach();
    expect(hasPantherDraftContext(text)).toBe(true);
    expect(hasPantherDraftContext("Explain panther-item")).toBe(false);
    expect(preparePantherDraftSend(first, text, local)).toBeNull();
    expect(preparePantherDraftSend(target, text, remote)).toBeNull();
    const pending = preparePantherDraftSend(target, text, local)!;
    expect(pending.isCurrent(remote)).toBe(false);
    store.setDraftThreadContext(target, { projectRef: scopeProjectRef(remote, projectId) });
    expect(store.getDraftSession(target)?.environmentId).toBe(remote);
    expect(pending.isCurrent()).toBe(false);
    expect(preparePantherDraftSend(target, text, remote)).toBeNull();
    expect(readPantherDraftContextRecords(target, text)).toBeNull();
    pending.acknowledge(scopeThreadRef(remote, first.threadId));
    expect(linkItemsToSession).not.toHaveBeenCalled();
  });

  it("links only confirmed destinations and keeps failed targets retryable without clearing newer work", () => {
    const { attach, target, store } = setup();
    const text = attach();
    const send = preparePantherDraftSend(target, text, local)!;
    store.clearComposerContent(target);
    expect(linkItemsToSession).not.toHaveBeenCalled();
    send.acknowledge(first);
    expect(linkItemsToSession).toHaveBeenCalledExactlyOnceWith(first, [company], expect.anything());
    const removed = attach(mail);
    store.clearComposerContent(target);
    const next = preparePantherDraftSend(target, "An unrelated prompt", local)!;
    next.acknowledge(source);
    next.release();
    expect(preparePantherDraftSend(target, removed, local)).toBeNull();
    const retry = preparePantherDraftSend(target, text, local)!;
    expect(retry.records).toEqual(send.records);
    const newer = attach(mail);
    retry.acknowledge(second);
    retry.release();
    expect(linkItemsToSession).toHaveBeenLastCalledWith(second, [company], expect.anything());
    expect(preparePantherDraftSend(target, text, local)).toBeNull();
    const withEmail = preparePantherDraftSend(target, newer, local)!;
    expect(withEmail.records).toMatchObject([{ payload: { archive: "[private]" } }]);
    withEmail.acknowledge(first);
    expect(linkItemsToSession).toHaveBeenLastCalledWith(
      first,
      [{ ...mail, title: "Email conversation" }],
      expect.anything(),
    );
    expect(makeItemSessionPrivate).not.toHaveBeenCalled();
    store.setDraftThreadContext(target, { pantherPrivate: true });
    const privateSend = preparePantherDraftSend(target, newer, local)!;
    privateSend.acknowledge(first);
    privateSend.acknowledge(second);
    expect(vi.mocked(makeItemSessionPrivate).mock.calls).toEqual([[first], [second]]);
    expect(linkItemsToSession).toHaveBeenCalledTimes(3);
  });

  it("applies the draft choice to the acknowledged thread across machine changes and promotion", () => {
    const { target, store, projectId } = setup();
    const ref = scopeThreadRef(remote, source.threadId);
    store.setPrompt(target, "An ordinary first turn");
    store.setDraftThreadContext(target, { pantherPrivate: true });
    store.setDraftThreadContext(target, { projectRef: scopeProjectRef(remote, projectId) });
    expect(store.getDraftSessionByRef(ref)?.pantherPrivate).toBe(true);
    expect(store.getComposerDraft(target)?.prompt).toBe("An ordinary first turn");
    store.setDraftThreadContext(target, { pantherPrivate: false });
    using send = preparePantherDraftSend(target, "An ordinary first turn", remote)!;
    store.clearComposerContent(target);
    // The employee changes visibility while the first message is being uploaded.
    store.setDraftThreadContext(target, { pantherPrivate: true });
    store.markDraftThreadPromoting(target, ref);
    store.finalizePromotedDraftThread(target);
    expect(makeItemSessionPrivate).not.toHaveBeenCalled();
    send.acknowledge(source);
    expect(makeItemSessionPrivate).not.toHaveBeenCalled();
    send.acknowledge(ref);
    expect(makeItemSessionPrivate).toHaveBeenCalledExactlyOnceWith(ref);
    expect(requestPublication).not.toHaveBeenCalled();
  });

  it("shares first turns and follow-ups with literal markers or handovers unless explicitly private", () => {
    const { target, store, attach } = setup();
    const text = attach({ ...company, kind: "team-session" }) + " Explain [private]";
    store.setDraftThreadContext(target, { pantherPrivate: true });
    store.setDraftThreadContext(target, { pantherPrivate: false });
    const send = preparePantherDraftSend(target, text, local)!;
    expect(send.records).toMatchObject([{ payload: { archive: "[private]" } }]);
    send.acknowledge(source);
    expect(requestPublication).toHaveBeenCalledExactlyOnceWith(source);
    const followup = preparePantherDraftSend(first, "[PRIVATE] is text", local)!;
    vi.mocked(isPrivateItemSession).mockReturnValueOnce(true);
    followup.acknowledge(first);
    expect(requestPublication).toHaveBeenCalledTimes(1);
    preparePantherDraftSend(first, "More", local)!.acknowledge(first);
    expect(requestPublication).toHaveBeenLastCalledWith(first);
    expect(makeItemSessionPrivate).not.toHaveBeenCalled();
  });

  it("moves only the newer draft into a promoted thread and drops evidence when a draft is discarded", () => {
    const { attach, target, store } = setup();
    const firstText = attach();
    const pending = preparePantherDraftSend(target, firstText, local)!;
    store.markDraftThreadPromoting(target, source);
    store.clearComposerContent(target);
    const nextText = attach(mail);
    store.finalizePromotedDraftThread(target);
    pending.acknowledge(source);
    pending.release();
    expect(readPantherDraftContextRecords(source, nextText)).toMatchObject([
      { payload: { title: mail.title } },
    ]);
    expect(readPantherDraftContextRecords(source, firstText)).toBeNull();
    expect(readPantherDraftContextRecords(target, nextText)).toBeNull();

    const discarded = setup();
    const discardedText = discarded.attach();
    discarded.store.clearDraftThread(discarded.target);
    expect(readPantherDraftContextRecords(discarded.target, discardedText)).toBeNull();
  });

  it("reads only acknowledged meeting references and follows every page through the current login", async ({
    onTestFinished,
  }) => {
    const { target, store } = setup();
    using login = vi.spyOn(admin, "titlecatSessionId").mockReturnValue("current-login");
    using _token = vi.spyOn(admin, "accessToken").mockResolvedValue("desktop-only");
    using _primary = vi.spyOn(environments, "readPrimaryEnvironmentId").mockReturnValue(local);
    using grant = vi.spyOn(titlecatMcp, "workspaceAgentGrant").mockResolvedValue(true);
    const note = { id: "not_1234567890ABCD", title: "Review", meetingAt: "2026-11-02T09:30:00Z" };
    const long = "Record 🐆 ".repeat(12000);
    const bridge = vi.fn(async ({ operation }: GranolaRequest): Promise<GranolaResponse> => {
      if (!("id" in operation) || operation.id !== note.id) throw new Error("Unrelated meeting");
      if (operation.type === "note")
        return {
          type: "note",
          note: {
            ...note,
            owner: "Alex",
            createdAt: note.meetingAt,
            summary: "Decision",
            hasPersonalNotes: true,
            attendees: [],
            passages: [],
            url: null,
          },
        };
      if (operation.type !== "transcript") throw new Error("Unexpected read");
      if (operation.cursor === "page2") return { type: "transcript", items: [], cursor: "page3" };
      const final = operation.cursor === "page3";
      return {
        type: "transcript",
        items: [{ speaker: "Alex", start: null, text: final ? "Final line Å" : long }],
        cursor: final ? null : "page2",
      };
    });
    const localStorage = createMemoryStorage();
    vi.stubGlobal("window", { localStorage, desktopBridge: { granola: bridge } });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    for (const destination of [target, first]) {
      store.clearComposerContent(destination);
      attachWorkObjectsToComposer({
        target: destination,
        threadRef: typeof destination === "string" ? source : first,
        objects: [granolaReference(note)],
      });
      const text = store.getComposerDraft(destination)!.prompt;
      using send = preparePantherDraftSend(destination, text, local)!;
      const request = decodeMeeting({
        ...first,
        type: "granolaRead",
        requestId: randomUUID(),
        record: send.records[0],
        input: { noteId: note.id, part: "summary" },
      });
      const projected = projectComposerContextForProvider({ text, records: send.records });
      expect(projected).toContain(note.id);
      expect(projected).toContain("t3_granola_read");
      expect(projected).not.toContain("Decision");
      expect(await readAttachedMeeting(request)).toEqual({ error: "reattach" });
      send.acknowledge(first);
      expect(await readAttachedMeeting({ ...request, ...second })).toEqual({ error: "reattach" });
      expect(
        await readAttachedMeeting({
          ...request,
          input: { ...request.input, noteId: "not_1234567890DCBA" },
        }),
      ).toEqual({ error: "reattach" });
      expect(await readAttachedMeeting(request)).toEqual({ text: "Decision", nextCursor: null });
      if (typeof destination === "string") {
        bridge.mockClear();
        let cursor: string | null = null;
        let speech = "";
        let pages = 0;
        do {
          const result = await readAttachedMeeting({
            ...request,
            input: { noteId: note.id, part: "transcript", ...(cursor ? { cursor } : {}) },
          });
          if ("error" in result) throw new Error(result.error);
          if (result.nextCursor) expect(result.nextCursor).not.toMatch(/^page/);
          if (!pages && result.nextCursor) {
            expect(
              await readAttachedMeeting({
                ...request,
                input: { ...request.input, cursor: result.nextCursor },
              }),
            ).toEqual({ error: "expired" });
          }
          speech += result.text;
          cursor = result.nextCursor;
        } while (cursor && ++pages < 50);
        expect(cursor).toBeNull();
        expect(speech).toBe(`Alex: ${long}\nAlex: Final line Å\n`);
        expect(bridge).toHaveBeenCalledTimes(3);
        bridge.mockImplementationOnce(async () => ({
          type: "note",
          note: {
            ...note,
            owner: "Alex",
            createdAt: note.meetingAt,
            summary: "a".repeat(12_100),
            hasPersonalNotes: false,
            attendees: [],
            passages: [],
            url: null,
          },
        }));
        const summary = await readAttachedMeeting(request);
        if (!("text" in summary) || !summary.nextCursor) throw new Error("Missing summary cursor");
        const continued = { ...request, input: { ...request.input, cursor: summary.nextCursor } };
        const chunk = await readAttachedMeeting(continued);
        if (!("text" in chunk) || !chunk.nextCursor) throw new Error("Missing continuation");
        expect(summary.text + chunk.text).toBe("a".repeat(12_000));
        expect(bridge).toHaveBeenCalledTimes(4);
        grant.mockResolvedValueOnce(false);
        const revoked = { ...request, input: { ...request.input, cursor: chunk.nextCursor } };
        expect(await readAttachedMeeting(revoked)).toEqual({ error: "reconnect" });
        expect(await readAttachedMeeting(revoked)).toEqual({ error: "expired" });
        expect(bridge).toHaveBeenCalledTimes(4);
        bridge.mockImplementationOnce(async () => {
          accountChanged("granola");
          return {
            type: "transcript",
            items: [{ speaker: "Alex", start: null, text: "Too late" }],
            cursor: null,
          };
        });
        expect(
          await readAttachedMeeting({ ...request, input: { noteId: note.id, part: "transcript" } }),
        ).toEqual({ error: "reconnect" });
      } else {
        localStorage.setItem("panther:agent-tools-disconnected", "true");
        expect(await readAttachedMeeting(request)).toEqual({ error: "reattach" });
        localStorage.removeItem("panther:agent-tools-disconnected");
        grant.mockResolvedValueOnce(false);
        expect(await readAttachedMeeting(request)).toEqual({ error: "reconnect" });
        login.mockReturnValue("other-login");
        expect(await readAttachedMeeting(request)).toEqual({ error: "reattach" });
        login.mockReturnValue("current-login");
        session.signOut();
      }
      expect(await readAttachedMeeting(request)).toEqual({ error: "reattach" });
    }
  });

  it("keeps one copy per draft of an unchanged transcript while allowing excerpts and deliberate reattachment", () => {
    const { target, store } = setup();
    const meeting = {
      kind: "granola-note",
      source: "Granola",
      title: "Workshop",
      complete: true,
      body: "talk ".repeat(13000),
    };
    const excerpt = { ...meeting, body: "A question" };
    expect(estimateWorkObjectInput(meeting)).toMatchObject({
      file: true,
      size: meeting.body.length,
    });
    expect(estimateWorkObjectInput(excerpt).file).toBe(false);
    const add = (...objects: (typeof meeting)[]) => {
      attachWorkObjectsToComposer({ target, threadRef: source, objects });
      return store.getComposerDraft(target)!.prompt;
    };
    const original = add(meeting);
    expect(add({ ...meeting })).toBe(original);
    const combined = add(meeting, excerpt, { ...excerpt });
    expect(readPantherDraftContextRecords(target, combined)).toHaveLength(2);
    store.clearComposerContent(target);
    const fresh = add(meeting);
    expect(fresh).not.toBe(original);
    expect(readPantherDraftContextRecords(target, fresh)).toHaveLength(1);
  });

  it("stores long transcripts as files and sends only a reference for each transcript", async () => {
    const source = {
      kind: "granola-note",
      source: "Granola",
      title: "Private meeting",
      complete: true,
    };
    const first = workObjectRecord({
      ...source,
      body: "one ".repeat(13000) + "First closing line",
    });
    const second = workObjectRecord({
      ...source,
      body: "two ".repeat(12000) + "Second closing line",
    });
    const small = workObjectRecord({ ...source, body: "short transcript" });
    const plan = (records: (typeof first)[]) => {
      const text = records.map(formatComposerContextReference).join(" ");
      const result = planWorkItemFiles(records, text)!;
      const decoded = decodeContext({
        version: 1,
        records: result.records,
      });
      return {
        ...result,
        projected: projectComposerContextForProvider({ text, records: decoded.records }),
      };
    };
    const inline = plan([first, small]);
    expect(inline.files).toHaveLength(0);
    expect(inline.records).toEqual([first, small]);
    const combined = plan([first, second, small]);
    expect(combined.files).toHaveLength(1);
    expect(combined.files[0]!.name).toContain(first.contextId);
    expect((await combined.files[0]!.file!.text()).endsWith("First closing line")).toBe(true);
    expect(combined.projected).not.toContain(combined.files[0]!.name);
    expect(combined.projected).not.toContain("Second closing line");
    expect(combined.projected).not.toContain("short transcript");
    expect(combined.projected.match(/"tool":"t3_work_item_read"/g)).toHaveLength(3);
    const ordinaryFile = {
      type: "file" as const,
      id: ChatAttachmentId.make("ordinary-file"),
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 100,
    };
    expect(withoutWorkItemAttachments([...combined.files, ordinaryFile], combined.records)).toEqual(
      [ordinaryFile],
    );
  });

  it.each([false, true])("titles a sent mail chip from the subject alone (file: %s)", (large) => {
    const record = workObjectRecord({
      ...mail,
      source: "Support",
      complete: true,
      body: "Any news? https://example.test/secret?sig=example",
      author: "Unrelated sender",
      fields: [{ label: "Mailbox", value: "Secret mailbox" }],
      thread: [
        {
          author: "Sender",
          body:
            "To: Private Recipient <test@example.test>\n\nThe deed lacks a notary stamp. token=EXAMPLE_1234 " +
            (large ? "extra ".repeat(12000) : ""),
        },
      ],
    });
    const other = workObjectRecord({
      ...mail,
      title: "Unrelated subject",
      source: "Gmail",
      body: "Private details",
    });
    const chip = formatComposerContextReference(record);
    const text = "Explain " + chip;
    const plan = planWorkItemFiles([record], text)!;
    expect(plan.files).toHaveLength(large ? 1 : 0);
    const context = decodeContext({ version: 1, records: [other, ...plan.records] });
    const message = { text, context, role: "user" as const };
    const initial = threadTitleMessageText(message);
    expect(formatThreadTitleContext([message]).message).toBe("USER:\n" + initial);
    expect(initial).not.toContain("The deed lacks a notary stamp");
    expect(initial).not.toContain("Any news?");
    expect(initial).toContain(mail.title);
    expect(initial).not.toMatch(/unrelated|private|secret|example|https:|panther-item/i);
    expect(initial.length).toBeLessThan(1_000);
    const sample = "~~~\n" + chip + "\n~~~";
    expect(threadTitleMessageText({ ...message, text: sample })).toBe(sample);
  });

  it("writes every message in chronological order with authors, dates and an intact final line", async () => {
    const first = { author: "A", at: "2026-02-01", body: "earliest ".repeat(14000) };
    const item = {
      ...mail,
      source: "Support",
      complete: true,
      thread: [first],
      author: "B",
      at: "2026-02-02",
      body: "Last line 🐆",
    };
    const records = [
      workObjectRecord(item),
      workObjectRecord({ ...item, body: "Second file ends here" }),
    ];
    const plan = planWorkItemFiles(records, "Review these threads")!;
    expect(plan.files).toHaveLength(2);
    expect(plan.files[0]!.name).not.toEqual(plan.files[1]!.name);
    for (const [index, record] of records.entries()) {
      const file = plan.files.find((candidate) => candidate.name.includes(record.contextId))!.file!;
      const body = index === 0 ? item.body : "Second file ends here";
      expect(await file.text()).toBe(
        `${mail.title}\nSupport\n\n2026-02-01 · A\n${first.body}\n\n2026-02-02 · B\n${body}`,
      );
    }
  });

  it("discards local evidence and ignores acknowledgements across a sign-out", () => {
    const { attach, target } = setup();
    const text = attach();
    const send = preparePantherDraftSend(target, text, local)!;
    useComposerDraftStore.getState().setDraftThreadContext(target, { pantherPrivate: true });
    const privateSend = preparePantherDraftSend(target, "No attachment", local)!;
    session.signOut();
    expect(send.isCurrent()).toBe(false);
    expect(privateSend.isCurrent()).toBe(false);
    expect(preparePantherDraftSend(target, text, local)).toBeNull();
    send.acknowledge(first);
    privateSend.acknowledge(second);
    expect(requestPublication).not.toHaveBeenCalled();
    expect(makeItemSessionPrivate).not.toHaveBeenCalled();
    expect(linkItemsToSession).not.toHaveBeenCalled();
  });
});
