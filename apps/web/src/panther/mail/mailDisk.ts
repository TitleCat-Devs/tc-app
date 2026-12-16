import {
  type GmailMessagePart,
  type GmailThread,
  hasCompleteBodies,
  type MailCacheProfile,
  type MailChanges,
} from "./gmailApi";
import { newerRevision, summarizeThread, type ThreadPage, type ThreadSummary } from "./mailModel";
import { measureMailAttempt } from "./mailUsage";

const WEEK = 7 * 86_400_000;
const KEPT_OLDER = 24;
const DB = "panther-mail";
const STORES = ["index", "bodies", "state"];
const bytes = new TextEncoder();
const text = new TextDecoder();

interface Sealed {
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly data: ArrayBuffer;
}

interface IndexRow extends Sealed {
  readonly expires: number;
  readonly older?: number;
}

interface MailIndex {
  readonly summary: ThreadSummary;
  readonly complete: boolean;
  readonly opens: number;
}

interface MailBody {
  readonly thread: GmailThread;
  readonly complete: boolean;
}

function read<A>(request: IDBRequest<A>) {
  return new Promise<A>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let database: Promise<IDBDatabase> | undefined;
function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onerror = () => reject(open.error);
    open.onupgradeneeded = () => {
      const index = open.result.createObjectStore("index");
      index.createIndex("expires", "expires");
      index.createIndex("older", "older");
      open.result.createObjectStore("bodies");
      open.result.createObjectStore("state");
    };
    open.onsuccess = () => {
      open.result.onversionchange = () => {
        open.result.close();
        database = undefined;
      };
      resolve(open.result);
    };
  });
  return database;
}

async function commit(db: IDBDatabase, run: (tx: IDBTransaction) => void) {
  const tx = db.transaction(STORES, "readwrite");
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    try {
      run(tx);
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

function clear(tx: IDBTransaction) {
  for (const name of STORES) tx.objectStore(name).clear();
}

export async function purgeMailDisk() {
  if (typeof indexedDB === "undefined") return;
  await commit(await openDatabase(), clear);
}

// A full Gmail response can contain small inline files. Cache text and references only.
function textParts(part: GmailMessagePart): GmailMessagePart {
  const clean = part.parts?.length ? { ...part, parts: part.parts.map(textParts) } : part;
  if (!part.body?.data) return clean;
  const file =
    part.filename ||
    part.headers?.some(
      (h) =>
        (h.name.toLowerCase() === "content-disposition" && /^\s*attachment/i.test(h.value)) ||
        (/^content-(?:disposition|type)$/i.test(h.name) &&
          /;\s*(?:file)?name\*?\s*=/i.test(h.value)),
    );
  if (!file && /^text\/(?:plain|html)$/i.test(part.mimeType ?? "text/plain")) return clean;
  const { data: _, ...body } = part.body;
  return { ...clean, body };
}

/**
 * The grant secret never enters IndexedDB. A fresh interactive login, employee or Google grant
 * derives a different key. The only clear indexes are opaque IDs, expiry and eviction order.
 */
export async function openMailDisk(
  { emailAddress: email, grantId, cacheKey }: MailCacheProfile,
  login: string,
  signal: AbortSignal,
) {
  const secret = Uint8Array.from(atob(cacheKey), (char) => char.charCodeAt(0));
  if (!login || !email || !grantId || secret.length !== 32)
    throw new Error("Missing mailbox grant");
  const salt = bytes.encode(JSON.stringify([login, email, grantId]));
  const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: bytes.encode(DB) },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const db = await openDatabase();
  const idFor = async (id: string) => {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      bytes.encode(JSON.stringify([login, email, grantId, id])),
    );
    return btoa(String.fromCharCode(...new Uint8Array(digest)));
  };
  const seal = async (name: string, value: unknown): Promise<Sealed> => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: bytes.encode(name) },
      key,
      bytes.encode(JSON.stringify(value)),
    );
    return { iv, data };
  };
  const unseal = async <A>(name: string, sealed: Sealed | undefined): Promise<A | undefined> => {
    if (!sealed) return undefined;
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: sealed.iv, additionalData: bytes.encode(name) },
      key,
      sealed.data,
    );
    signal.throwIfAborted();
    return JSON.parse(text.decode(decrypted)) as A;
  };
  const get = <A>(store: string, id: string) => {
    signal.throwIfAborted();
    return read(db.transaction(store).objectStore(store).get(id) as IDBRequest<A | undefined>);
  };
  const state = async <A>(id: string) => unseal<A>(id, await get<Sealed>("state", id));
  const owner = await state<string>("owner").catch(() => undefined);
  const marker = await seal("owner", "verified");
  if (owner !== "verified") {
    signal.throwIfAborted();
    await commit(db, (tx) => {
      clear(tx);
      tx.objectStore("state").put(marker, "owner");
    });
  }

  let writes = Promise.resolve();
  function write<A>(run: () => Promise<A>) {
    const result = writes.then(() => {
      signal.throwIfAborted();
      return run();
    });
    writes = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function indexEntry(id: string) {
    const row = await get<IndexRow>("index", id);
    if (!row || row.expires <= Date.now()) return undefined;
    return unseal<MailIndex>("index:" + id, row);
  }
  async function body(id: string) {
    return unseal<MailBody>("body:" + id, await get<Sealed>("bodies", id));
  }
  async function prepare({ thread, complete }: MailBody, opened: boolean, reset: boolean) {
    const id = await idFor(thread.id);
    const previous = reset ? undefined : await indexEntry(id);
    const now = Date.now();
    const newer = previous && newerRevision(previous.summary.historyId, thread.historyId ?? "");
    const same = previous && previous.summary.historyId === thread.historyId;
    if (newer || (!opened && same && (previous.complete || !complete))) return null;
    if (opened && same && previous.complete) {
      const row = await get<IndexRow>("index", id);
      if (!row?.older) return null;
      const opens = Math.min(100, previous.opens + 1);
      const header = await seal("index:" + id, { ...previous, opens });
      return { id, row: { ...header, expires: now + WEEK, older: opens * WEEK + now } };
    }
    const messages = (thread.messages ?? [])
      .filter(
        (message) =>
          !message.labelIds?.some(
            (label) => label === "DRAFT" || label === "SPAM" || label === "TRASH",
          ) &&
          (opened || Number(message.internalDate) > now - WEEK),
      )
      .map((message) =>
        message.payload ? { ...message, payload: textParts(message.payload) } : message,
      );
    if (!messages.length) return { id };
    const oldest = Math.min(...messages.map((message) => Number(message.internalDate) || 0));
    const older = oldest <= now - WEEK;
    const saved: GmailThread = { id: thread.id, historyId: thread.historyId ?? "", messages };
    const whole = !!(
      complete &&
      messages.length === thread.messages?.length &&
      hasCompleteBodies(saved)
    );
    const opens = Math.min(100, (previous?.opens ?? 0) + Number(opened));
    const index: MailIndex = { complete: whole, summary: summarizeThread(saved, email), opens };
    const [header, data] = await Promise.all([
      seal("index:" + id, index),
      seal("body:" + id, { thread: saved, complete: whole }),
    ]);
    const row: IndexRow = {
      ...header,
      expires: older ? now + WEEK : Math.min(oldest, now) + WEEK,
      ...(older ? { older: opens * WEEK + now } : {}),
    };
    return { id, row, data };
  }

  async function save(
    threads: readonly MailBody[],
    removed: readonly string[],
    opened: boolean,
    cursor?: string,
    reset = false,
    trimming = false,
  ) {
    const removedIds = new Set(removed);
    const prunedPages =
      !reset && removedIds.size
        ? await Promise.all(
            (["INBOX", "SENT"] as const).map(async (label) => {
              const saved = await state<ThreadPage>(label).catch(() => undefined);
              if (!saved?.threads.some((row) => removedIds.has(row.id))) return undefined;
              const remaining = saved.threads.filter((row) => !removedIds.has(row.id));
              // Only recent rows are stored, so a pruned page cannot prove the mailbox is empty.
              if (!remaining.length) return { label, sealed: null };
              return { label, sealed: await seal(label, { ...saved, threads: remaining }) };
            }),
          )
        : [];
    const [rows, deleted, next] = await Promise.all([
      Promise.all(threads.map((thread) => prepare(thread, opened, reset || trimming))),
      Promise.all(removed.map(idFor)),
      cursor ? seal("cursor", cursor) : undefined,
    ]);
    signal.throwIfAborted();
    await commit(db, (tx) => {
      const stateStore = tx.objectStore("state");
      const index = tx.objectStore("index");
      const bodies = tx.objectStore("bodies");
      if (reset) {
        clear(tx);
        stateStore.put(marker, "owner");
      }
      for (const row of rows) {
        if (!row) continue;
        if (row.row) {
          index.put(row.row, row.id);
          if (row.data) bodies.put(row.data, row.id);
        } else deleted.push(row.id);
      }
      for (const id of deleted) {
        index.delete(id);
        bodies.delete(id);
      }
      for (const update of prunedPages) {
        if (!update) continue;
        if (update.sealed) stateStore.put(update.sealed, update.label);
        else stateStore.delete(update.label);
      }
      // A killed process or quota failure must never advance past a body it did not save.
      if (next) stateStore.put(next, "cursor");
    });
  }

  async function trim() {
    const index = db.transaction("index").objectStore("index");
    const [expired, older] = await Promise.all([
      read(index.index("expires").getAllKeys(IDBKeyRange.upperBound(Date.now()))),
      read(index.index("older").getAllKeys()),
    ]);
    const discard = new Set([...expired, ...older.slice(0, -KEPT_OLDER)]);
    const evicted: string[] = [];
    for (const id of discard) {
      signal.throwIfAborted();
      const entry = await body(String(id)).catch(() => undefined);
      if (entry) {
        // Only the oldest message may have aged out. Retain the recent part of the thread.
        await save([entry], [], false, undefined, false, true);
        evicted.push(entry.thread.id);
      } else {
        signal.throwIfAborted();
        await commit(db, (tx) => {
          tx.objectStore("bodies").delete(id);
          tx.objectStore("index").delete(id);
        });
      }
    }
    return evicted;
  }

  return {
    email,
    grantId,
    cursor: () => state<string>("cursor"),
    trim: () => write(trim),
    apply: (page: MailChanges, reset: boolean) =>
      write(() => {
        if (page.emailAddress !== email || page.grantId !== grantId)
          throw new DOMException("Mailbox changed", "AbortError");
        return save(
          page.threads.map(({ id, historyId, messages, complete }) => ({
            thread: { id, historyId, messages },
            complete,
          })),
          page.removed,
          false,
          page.cursor,
          reset,
        );
      }),
    remove: (id: string) => write(() => save([], [id], false)),
    save: (thread: GmailThread, opened: boolean) =>
      write(async () => {
        await save([{ thread, complete: true }], [], opened);
        if (opened) await trim();
      }),
    async summary(threadId: string) {
      const item = await indexEntry(await idFor(threadId));
      return item?.complete ? item.summary : undefined;
    },
    async read(threadId: string) {
      const finish = measureMailAttempt("cache.read");
      try {
        const id = await idFor(threadId);
        const row = await indexEntry(id);
        if (!row) return undefined;
        const item = await body(id);
        if (item?.thread.id !== threadId || item.thread.historyId !== row.summary.historyId)
          return undefined;
        return item;
      } finally {
        finish();
      }
    },
    async page(label: "INBOX" | "SENT") {
      const page = await state<ThreadPage>(label);
      if (!page || page.fetchedAt <= Date.now() - WEEK) return;
      const threads = page.threads.filter((row) => row.date > Date.now() - WEEK);
      return threads.length || !page.threads.length ? { ...page, threads } : undefined;
    },
    savePage(page: ThreadPage) {
      const label = page.view.kind === "label" ? page.view.labelId : undefined;
      if (label !== "INBOX" && label !== "SENT") return Promise.resolve();
      return write(async () => {
        const threads = page.threads
          .slice(0, 25)
          .filter(
            (row) =>
              row.date > Date.now() - WEEK &&
              row.messageCount > 0 &&
              !row.labelIds.includes("DRAFT"),
          );
        const sealed =
          threads.length || !page.threads.length
            ? await seal(label, {
                ...page,
                threads,
                nextPageToken: page.threads.length > 25 ? undefined : page.nextPageToken,
              })
            : null;
        signal.throwIfAborted();
        await commit(db, (tx) => {
          const stateStore = tx.objectStore("state");
          if (sealed) stateStore.put(sealed, label);
          else stateStore.delete(label);
        });
      });
    },
  };
}

export type MailDisk = Awaited<ReturnType<typeof openMailDisk>>;
