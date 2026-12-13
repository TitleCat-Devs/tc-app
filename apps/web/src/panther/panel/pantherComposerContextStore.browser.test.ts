import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  projectComposerContextForProvider,
} from "@t3tools/shared/composerContextReferences";
import { expect, it } from "vite-plus/test";

// Each document gets a fresh Zustand store, attachment map and key cache on the same origin.
async function restart(frame: HTMLIFrameElement, sessionId: string) {
  frame.remove();
  localStorage.setItem("panther:titlecat-auth", JSON.stringify({ sessionId, accessToken: "test" }));
  frame.srcdoc = `<script>
    window.stores = Promise.all([
      import("${new URL("../../composerDraftStore.ts", import.meta.url)}"),
      import("${new URL("./pantherComposerContextStore.ts", import.meta.url)}"),
      import("${new URL("../persistedCache.ts", import.meta.url)}")
    ]);
  </script>`;
  const loaded = new Promise<void>((resolve) => {
    frame.onload = () => resolve();
  });
  document.body.append(frame);
  await loaded;
  const tab = frame.contentWindow as Window & {
    stores: Promise<
      [
        typeof import("../../composerDraftStore"),
        typeof import("./pantherComposerContextStore"),
        typeof import("../persistedCache"),
      ]
    >;
  };
  const [composer, panther, cache] = await tab.stores;
  await panther.draftItemsReady;
  return { composer, panther, cache, store: composer.useComposerDraftStore.getState() };
}

function result<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

it("restores private email and full transcripts only for the original login and machine", async () => {
  using cleanup = new DisposableStack();
  const frame = cleanup.adopt(document.createElement("iframe"), (node) => node.remove());
  const { composer, panther, store, cache } = await restart(frame, "employee-A");
  const target = composer.DraftId.make("draft");
  const local = EnvironmentId.make("local");
  const threadRef = scopeThreadRef(local, ThreadId.make("thread"));
  store.setProjectDraftThreadId(scopeProjectRef(local, ProjectId.make("project")), target, {
    threadId: threadRef.threadId,
  });
  store.setPrompt(target, "Compare these sources");
  const email = { kind: "email", source: "Gmail", title: "Budget", body: "Synthetic mail body" };
  const transcript = {
    kind: "granola-note",
    source: "Granola",
    title: "Workshop",
    complete: true,
    body: "Speaker: test line.\n".repeat(6000) + "Final line",
  };
  const selectedFile = {
    kind: "email",
    source: "Gmail attachment",
    title: "Budget.pdf",
    body: "",
    mailFile: { mimeType: "application/pdf", data: "JVBERi0xLjQKAP8" },
    complete: true,
  };
  const objects = [email, transcript, selectedFile];
  const cached = new Promise<void>((resolve) => {
    const unsubscribe = cache.subscribeCache(() => {
      if (cache.cacheKeys("draft-item:").length !== objects.length) return;
      unsubscribe();
      resolve();
    });
  });
  panther.attachWorkObjectsToComposer({ target, threadRef, objects });
  store.setDraftThreadContext(target, { pantherPrivate: true });
  const prompt = store.getComposerDraft(target)!.prompt;
  const original = panther.readPantherDraftContextRecords(target, prompt);
  expect(original).toMatchObject(
    objects.map((item) => ({ payload: { ...item, archive: "[private]" } })),
  );
  await cached;

  // A fresh draft can populate memory before IndexedDB opens. Let it queue the writes
  // before the read-only transaction below waits for their commit.
  await cache.cacheReady;
  const db = await result(indexedDB.open("panther-cache"));
  const rows = db
    .transaction("entries")
    .objectStore("entries")
    .getAll(IDBKeyRange.bound("draft-item:", "draft-item:\uffff"));
  db.close();
  const saved: unknown[] = await result(rows);
  expect(saved).toHaveLength(objects.length);
  for (const row of saved) {
    expect(row).toMatchObject({
      value: {
        key: { extractable: false, algorithm: { name: "AES-GCM" } },
        content: expect.any(ArrayBuffer),
      },
    });
  }
  frame.contentWindow!.dispatchEvent(new Event("beforeunload"));
  expect(localStorage.getItem(composer.COMPOSER_DRAFT_STORAGE_KEY)).toContain(prompt);
  const stored = JSON.stringify([localStorage, saved], (_, value: unknown) =>
    value instanceof ArrayBuffer ? new TextDecoder().decode(value) : value,
  );
  expect(stored).not.toContain(email.body);
  expect(stored).not.toContain(selectedFile.mailFile.data);
  expect(stored).not.toContain("Final line");

  const restored = await restart(frame, "employee-A");
  expect(restored.store.getDraftSession(target)?.pantherPrivate).toBe(true);
  expect(restored.store.getComposerDraft(target)?.prompt).toBe(prompt);
  expect(restored.panther.readPantherDraftContextRecords(target, prompt)).toEqual(original);
  using send = restored.panther.preparePantherDraftSend(target, prompt, local)!;
  expect(send.hasFiles).toBe(true);
  const projected = projectComposerContextForProvider({ text: prompt, records: send.records });
  expect(projected).not.toContain(selectedFile.mailFile.data);
  expect(projected).toContain("Budget.pdf");
  expect(projected.match(/archive="\[private\]"/g)).toHaveLength(objects.length);
  expect(projected.match(/"archive":"\[private\]"/g)).toHaveLength(objects.length);
  expect(
    restored.panther.preparePantherDraftSend(target, prompt, EnvironmentId.make("remote")),
  ).toBeNull();

  restored.store.setDraftThreadContext(target, { pantherPrivate: false });
  frame.contentWindow!.dispatchEvent(new Event("beforeunload"));
  const other = await restart(frame, "employee-B");
  expect(other.store.getDraftSession(target)?.pantherPrivate).toBeUndefined();
  expect(other.store.getComposerDraft(target)?.prompt).toBe(prompt);
  for (const chip of collectComposerContextReferences(prompt)) {
    expect(other.panther.preparePantherDraftSend(target, chip.source, local)).toBeNull();
  }
});
