import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  ChatAttachmentId,
  EnvironmentId,
  MessageId,
  OrchestrationMessageContext,
  ThreadId,
  type ComposerContextRecord,
} from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  formatComposerContextReference,
  projectComposerContextForProvider,
} from "@t3tools/shared/composerContextReferences";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import * as logic from "../../components/ChatView.logic";
import { rewindToMessage } from "../../components/chat/chatViewSend";
import { buildComposerPromptHistoryEntries } from "../../components/chat/composerPromptHistory";
import { useComposerDraftStore } from "../../composerDraftStore";
import { attachmentContextRecord } from "../../lib/composerContextRecords";
import * as session from "../../state/session";
import type { ChatMessage } from "../../types";
import { accountChanged } from "../connections/accountChanges";
import { workObjectRecord } from "../objects/workObject";
import * as admin from "../titlecat/titlecatAdmin";
import {
  attachWorkObjectsToComposer,
  clearPantherDraftContexts,
  preparePantherDraftSend,
  readPantherDraftContextRecords,
} from "./pantherComposerContextStore";
import { hasPantherReceipt, preparePantherReceipt } from "./pantherSendReceipts";
import { planWorkItemFiles } from "./workItemFiles";

vi.mock("../../components/ui/toast", () => ({
  stackedThreadToast: (input: unknown) => input,
  toastManager: { add: vi.fn() },
}));
vi.mock("../links/itemSessionsStore", () => ({
  isPrivateItemSession: () => false,
  linkItemsToSession: vi.fn(),
  makeItemSessionPrivate: vi.fn(),
}));

const ref = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("original"));
const decodeContext = Schema.decodeUnknownSync(OrchestrationMessageContext);
const company = {
  kind: "crm-company",
  source: "CRM",
  title: "Customer",
  body: "Synthetic company",
};
const meeting = {
  kind: "granola-note",
  title: "Synthetic meeting",
  source: "Granola",
  fields: [{ label: "Meeting", value: "Review" }],
  complete: true,
  body: "Last line 🐆",
};

function message(records: ReadonlyArray<ComposerContextRecord>): ChatMessage {
  return {
    id: MessageId.make("message"),
    role: "user",
    runId: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    streaming: false,
    text: `Compare ${records.map(formatComposerContextReference).join(" with ")} please`,
    context: decodeContext({ version: 1, records }),
  };
}

function setup() {
  const login = vi.spyOn(admin, "titlecatSessionId").mockReturnValue("current-login");
  vi.spyOn(session, "readPreparedConnection").mockReturnValue({
    httpBaseUrl: "https://local.test",
  } as never);
  vi.spyOn(logic, "waitForRevertedMessage").mockImplementation(async (_ref, _turn, _id, revert) => {
    await revert();
    return [];
  });
  const revert = vi.fn(async () => AsyncResult.success(undefined));
  const download = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Missing file"));
  const edit = (message: ChatMessage, target = ref) =>
    rewindToMessage({
      message,
      environmentId: ref.environmentId,
      routeThreadRef: ref,
      threadId: ref.threadId,
      turnCount: 0,
      restoreFiles: false,
      checkpoint: undefined,
      draftTarget: target,
      composerHasPendingAttachments: false,
      createAssetUrl: async () =>
        AsyncResult.success({ relativeUrl: "/api/assets/a/file", expiresAt: 1 }),
      revertThreadCheckpoint: revert,
    });
  const store = useComposerDraftStore.getState();
  return { edit, revert, login, download, store, draft: () => store.getComposerDraft(ref) };
}

function largeMeeting() {
  const item = { ...meeting, body: "Meeting text ".repeat(6000) + meeting.body };
  const plan = planWorkItemFiles([workObjectRecord(item)], "")!;
  const { file, ...metadata } = plan.files[0]!;
  const attachment = { ...metadata, id: ChatAttachmentId.make("uploaded") };
  preparePantherReceipt(plan.records)(ref);
  const sent = { ...message(plan.records), attachments: [attachment] };
  return { item, sent, file: file!, record: plan.records[0]! };
}

afterEach(() => {
  clearPantherDraftContexts(ref);
  useComposerDraftStore.getState().clearComposerContent(ref);
  vi.restoreAllMocks();
});

describe("Edit from here with Panther evidence", () => {
  it("restores fresh inline chips next to an existing draft only after a confirmed send", async () => {
    const { edit, revert, store, draft } = setup();
    attachWorkObjectsToComposer({ target: ref, threadRef: ref, objects: [company, meeting] });
    using send = preparePantherDraftSend(ref, draft()!.prompt, ref.environmentId)!;
    const sent = message(send.records);
    expect((await edit(sent)).error).toMatch(/reattach/i);
    expect(revert).not.toHaveBeenCalled();
    store.clearComposerContent(ref);
    send.acknowledge(ref);
    send.release();
    attachWorkObjectsToComposer({
      target: ref,
      threadRef: ref,
      objects: [{ ...company, body: "New work" }],
    });
    const newer = draft()!.prompt;
    expect((await edit(sent)).error).toBeNull();
    expect(draft()!.prompt).toContain(`${newer}\n\nCompare `);
    const restored = readPantherDraftContextRecords(ref, draft()!.prompt)!;
    expect(restored).toMatchObject([
      { payload: { body: "New work" } },
      { payload: company },
      { payload: { ...meeting, archive: "[private]" } },
    ]);
    for (const record of send.records) expect(draft()!.prompt).not.toContain(record.contextId);
    expect(draft()!.prompt).not.toContain(meeting.body);
    accountChanged("granola");
    expect(preparePantherDraftSend(ref, draft()!.prompt, ref.environmentId)).toBeNull();
  });

  it("sends a selected PDF as original bytes and restores the verified file without encoding it in the prompt", async () => {
    const { edit, download, draft } = setup();
    const item = {
      kind: "email",
      source: "Gmail attachment",
      title: "Invoice.pdf",
      complete: true,
      body: "",
      mailFile: { mimeType: "application/pdf", data: "JVBERi0xLjQKAP8" },
    };
    const plan = planWorkItemFiles([workObjectRecord(item)], "")!;
    const { file, ...attachment } = plan.files[0]!;
    expect(attachment.mimeType).toBe("application/pdf");
    expect(attachment.name).toMatch(/\.pdf$/);
    expect(JSON.stringify(plan.records)).not.toContain(item.mailFile.data);
    const bytes = [37, 80, 68, 70, 45, 49, 46, 52, 10, 0, 255];
    expect([...new Uint8Array(await file!.arrayBuffer())]).toEqual(bytes);
    preparePantherReceipt(plan.records)(ref);
    const sent = { ...message(plan.records), attachments: [attachment] };
    download.mockResolvedValueOnce(new Response(file));
    expect((await edit(sent)).error).toBeNull();
    const prompt = draft()!.prompt;
    const records = readPantherDraftContextRecords(ref, prompt)!;
    const retry = planWorkItemFiles(records, prompt)!;
    expect([...new Uint8Array(await retry.files[0]!.file!.arrayBuffer())]).toEqual(bytes);
    accountChanged("google");
    expect(preparePantherDraftSend(ref, prompt, ref.environmentId)).toBeNull();
  });

  it("recovers a generated transcript before rewind, retaining the user's own same-named upload and chip", async () => {
    const { edit, download, draft } = setup();
    const { record, file, sent } = largeMeeting();
    const user = { ...sent.attachments[0]!, id: ChatAttachmentId.make("user"), sizeBytes: 4 };
    const upload = attachmentContextRecord({ attachment: user, attachmentId: user.id });
    download.mockResolvedValueOnce(new Response(file)).mockResolvedValueOnce(new Response("mine"));
    const result = await edit({
      ...message([record, upload]),
      attachments: [...sent.attachments, user],
    });
    expect(result.error).toBeNull();
    expect(draft()!.files).toHaveLength(1);
    expect(await draft()!.files[0]!.file!.text()).toBe("mine");
    expect(collectComposerContextReferences(draft()!.prompt)).toMatchObject([
      { kind: "panther-item" },
      { kind: "file", contextId: `file_${draft()!.files[0]!.id}` },
    ]);
    const text = draft()!.prompt;
    const records = readPantherDraftContextRecords(ref, text)!;
    const retry = planWorkItemFiles(records, text)!;
    using resend = preparePantherDraftSend(ref, text, ref.environmentId);
    expect(resend?.records).toEqual(retry.records);
    expect(retry.files).toHaveLength(1);
    expect(retry.files[0]!.name).not.toBe(file.name);
    expect(await retry.files[0]!.file!.text()).toBe(await file.text());
    const projected = projectComposerContextForProvider({ text, records: retry.records });
    expect(projected).toContain('archive="[private]"');
    expect(projected).toContain('"archive":"[private]"');
    expect(projected).toContain("t3_work_item_read");
    expect(projected).not.toContain(retry.files[0]!.name);
    expect(projected).not.toContain(meeting.body);
  });

  it("reuses an identical transcript already attached in the draft", async () => {
    const { edit, download, draft } = setup();
    const { item, file, sent } = largeMeeting();
    attachWorkObjectsToComposer({ target: ref, threadRef: ref, objects: [item] });
    download.mockResolvedValueOnce(new Response(file));
    expect((await edit(sent)).error).toBeNull();
    expect(readPantherDraftContextRecords(ref, draft()!.prompt)).toHaveLength(1);
    expect(draft()!.files).toHaveLength(0);
  });

  it("blocks missing, orphaned and changed files before rollback", async () => {
    const { edit, download, revert, store, draft } = setup();
    const { sent } = largeMeeting();
    store.setPrompt(ref, "Leave this intact");
    for (const broken of [
      { ...sent, attachments: [] },
      { ...sent, context: undefined, text: "Missing record" },
      { ...sent, context: undefined },
    ])
      expect((await edit(broken)).error).toMatch(/reattach/i);
    expect(download).not.toHaveBeenCalled();
    download.mockResolvedValueOnce(new Response("Changed content"));
    expect((await edit(sent)).error).toMatch(/reattach/i);
    expect(revert).not.toHaveBeenCalled();
    expect(draft()!.prompt).toBe("Leave this intact");
  });

  it("checks employee, destination, record and connected account even across pending work", async () => {
    const { edit, login, download, revert } = setup();
    const { record, file, sent } = largeMeeting();
    const other = scopeThreadRef(ref.environmentId, ThreadId.make("other"));
    // A later queue edit only carries a pointer to a file. It cannot certify the file's contents.
    preparePantherReceipt(structuredClone([record]))(other);
    expect(hasPantherReceipt(other, record)).toBe(false);
    expect(
      hasPantherReceipt(scopeThreadRef(EnvironmentId.make("remote"), ref.threadId), record),
    ).toBe(false);
    expect(hasPantherReceipt(ref, { ...record, label: "Changed" })).toBe(false);
    expect((await edit(sent, other)).error).toMatch(/reattach/i);
    login.mockReturnValue("different-login");
    expect((await edit(sent)).error).toMatch(/reattach/i);
    expect(download).not.toHaveBeenCalled();
    login.mockReturnValue("current-login");
    accountChanged("google");
    const late = preparePantherReceipt([record]);
    download.mockImplementationOnce(async () => {
      accountChanged("granola");
      return new Response(file);
    });
    expect((await edit(sent)).error).toMatch(/reattach/i);
    expect(download).toHaveBeenCalledOnce();
    late(ref);
    expect(hasPantherReceipt(ref, record)).toBe(false);
    expect(revert).not.toHaveBeenCalled();
  });

  it("does not restore private material to a new employee while the server is rewinding", async () => {
    const { edit, login, revert, store, draft } = setup();
    const record = workObjectRecord(meeting);
    preparePantherReceipt([record])(ref);
    store.setPrompt(ref, "Keep this draft");
    revert.mockImplementationOnce(async () => {
      login.mockReturnValue("new-login");
      return AsyncResult.success(undefined);
    });
    expect((await edit(message([record]))).error).toMatch(/rewound.*reattach/i);
    expect(draft()!.prompt).toBe("Keep this draft");
  });

  it("restores an ordinary T3 upload without a Panther login even if its name looks generated", async () => {
    const { edit, login, draft, download } = setup();
    login.mockReturnValue(null);
    const attachment = {
      id: ChatAttachmentId.make("ordinary"),
      type: "file" as const,
      name: "panther-item_1_2_3_4.txt",
      sizeBytes: 4,
      mimeType: "text/plain",
    };
    const record = attachmentContextRecord({ attachment, attachmentId: attachment.id });
    download.mockResolvedValueOnce(new Response("mine"));
    expect((await edit({ ...message([record]), attachments: [attachment] })).error).toBeNull();
    expect(await draft()!.files[0]!.file!.text()).toBe("mine");
    expect(draft()!.prompt).toContain(`file_${draft()!.files[0]!.id}`);
  });

  it("leaves ordinary prompts recallable without resurrecting evidence or an incomplete command", () => {
    const sent = message([workObjectRecord(meeting)]);
    const history = buildComposerPromptHistoryEntries([
      {
        id: "ordinary",
        role: "user",
        text: "Review [Terminal](t3-context://v1/terminal/term-1) please",
      },
      sent,
      { ...sent, id: "orphan", context: undefined },
    ]);
    expect(history.map((entry) => entry.prompt)).toEqual(["Review please"]);
  });
});
