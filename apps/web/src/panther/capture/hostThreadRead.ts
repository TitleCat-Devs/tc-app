import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcSubscriptionAtomFamily,
  executeAtomQuery,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  ORCHESTRATION_V2_WS_METHODS,
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2GetTurnItemResult,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadStreamItem,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Atom, AsyncResult } from "effect/reactivity";
import * as Stream from "effect/Stream";

import { randomUUID } from "../../lib/utils";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { readEnvironmentScope } from "../../state/session";
import {
  isPrivateItemSession,
  isPrivateWithdrawalPending,
  onVisibilityChange,
} from "./threadVisibility";
import type { ThreadReadNotice } from "../team-sessions/threadReadNotice";
import { openTitlecatStream } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { encodeTeamPacket, liveThreadScope } from "./liveThreadScope";
import { threadHistory } from "./loadTeamTranscript";
import { readPublications } from "./publicThreads";
import { openThreadAsset } from "./openThreadAsset";
import { sharedSubagentScope } from "./sharedSubagent";
import { readShell } from "./usePublicThreads";

const encodeItem = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadStreamItem));
const encodeHistory = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage));
const encodeDetail = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2GetTurnItemResult));
const encodeOutput = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2CommandOutputFrame));

interface Host {
  readonly ref: ScopedThreadRef;
  readonly root: ScopedThreadRef;
  readonly subagents: readonly ThreadId[];
  readonly family: ReturnType<typeof sharedSubagentScope>;
  readonly id: string;
  readonly key: string;
  readonly epoch: number;
  readonly scope: ReturnType<typeof liveThreadScope>;
  readonly lifetime: AbortController;
}
const hosts = new Map<string, Host>();
const pending = new Map<string, AbortController>();

function publicationAvailable(root: ScopedThreadRef, id: string, epoch: number) {
  if (
    epoch !== titlecatSessionEpoch() ||
    isPrivateItemSession(root) ||
    isPrivateWithdrawalPending(root) ||
    readPublications().get(scopedThreadKey(root))?.id !== id ||
    !readEnvironmentScope(root.environmentId, AuthOrchestrationReadScope)
  )
    return false;
  const shell = readShell(root);
  return !!shell && !shell.deletedAt;
}

function allowed(host: Host) {
  return publicationAvailable(host.root, host.id, host.epoch) && !!host.family.read(host.subagents);
}

async function openHost(notice: ThreadReadNotice, lifetime: AbortController) {
  const { id, readId } = notice;
  if (hosts.has(readId)) return;
  const published = Array.from(readPublications().values()).find((p) => p.id === id);
  if (!published) return;
  const root = published.ref;
  const subagents = notice.subagents ?? [];
  const epoch = titlecatSessionEpoch();
  if (!publicationAvailable(root, id, epoch)) return;
  const family = sharedSubagentScope(root, lifetime.signal);
  const ref = await family.resolve(subagents);
  if (!ref || lifetime.signal.aborted || hosts.has(readId)) return;
  const host: Host = {
    id,
    ref,
    root,
    subagents,
    epoch,
    family,
    key: randomUUID().replaceAll("-", ""),
    lifetime,
    scope: liveThreadScope(ref),
  };
  if (!allowed(host)) return;
  hosts.set(readId, host);
  const close = () => host.lifetime.abort();
  const off = onTitlecatSessionReset(close);
  const watch = onVisibilityChange(() => {
    if (!allowed(host)) close();
  });
  host.lifetime.signal.addEventListener(
    "abort",
    () => {
      off();
      watch();
      hosts.delete(readId);
    },
    { once: true },
  );
  return host;
}

const chunkSize = 4 * 1024 * 1024;
function responseWriter(host: Host, ticket: string, lifetime: AbortController) {
  const { signal } = lifetime;
  const send = async (data: Blob, state: "done" | "more" | "error", total: number) => {
    if (!allowed(host)) throw new Error("Thread unavailable");
    const query = new URLSearchParams({ host: host.key, ticket, state, size: String(total) });
    const result = await openTitlecatStream(
      "/api/sessions/answer-live?" + query,
      AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      data,
    );
    await result.body?.cancel();
    if (!result.ok) throw new Error("Read ended");
  };
  // Serialize heartbeats with multi-part deliveries. A packet can span several requests.
  let tail = Promise.resolve();
  return (data: Blob, state: "done" | "more" | "error", total = data.size) => {
    tail = tail.then(async () => {
      for (let offset = 0; offset < data.size || offset === 0; offset += chunkSize) {
        const end = offset + chunkSize;
        await send(data.slice(offset, end), end >= data.size ? state : "more", total);
      }
    });
    return tail;
  };
}

async function serve(host: Host, read: ThreadReadNotice, lifetime: AbortController) {
  const { signal } = lifetime;
  const { op, target } = read;
  const { scope, ref } = host;
  const { environmentId, threadId } = ref;
  const write = responseWriter(host, read.ticket, lifetime);
  const itemId = scope.item(target, op === "command");
  const options = {
    signal,
    reportFailure: false,
    reportDefect: false,
    label: "Panther thread read",
  };
  if (op === "stream" || (op === "command" && itemId)) {
    // A fresh subscription starts with a bounded T3 snapshot. Tap the stream before the
    // atom coalesces renders so a fast burst of updates never drops a turn item.
    const stream: Atom.Atom<AsyncResult.AsyncResult<void, unknown>> =
      op === "stream"
        ? createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
            label: "panther:read:thread",
            tag: ORCHESTRATION_V2_WS_METHODS.subscribeThread,
            idleTtlMs: 0,
            transform: (items) =>
              items.pipe(
                Stream.filter((item) => item.kind !== "unknown-event"),
                Stream.groupedWithin(128, "300 millis"),
                Stream.mapEffect((batch) =>
                  Effect.promise(async () => {
                    const lines = [];
                    for (const packet of batch)
                      lines.push(
                        encodeTeamPacket(encodeItem(await scope.packet(packet, signal))) + "\n",
                      );
                    await write(new Blob(lines), "more", 0);
                  }),
                ),
              ),
          })({
            environmentId,
            input: {
              threadId,
              acceptBoundedSnapshot: true,
              acceptCompactTurnItems: true,
              acceptDedupedBodies: true,
              acceptCompactIds: true,
            },
          })
        : createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
            label: "panther:read:output",
            tag: ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
            idleTtlMs: 0,
            transform: (frames) =>
              frames.pipe(
                Stream.takeUntil((frame) => !frame.running),
                Stream.groupedWithin(128, "300 millis"),
                Stream.mapEffect((batch) =>
                  Effect.promise(async () => {
                    const done = !batch.at(-1)?.running;
                    await write(
                      new Blob(batch.map((frame) => encodeTeamPacket(encodeOutput(frame)) + "\n")),
                      done ? "done" : "more",
                      0,
                    );
                    if (done) lifetime.abort();
                  }),
                ),
              ),
          })({ environmentId, input: { threadId, itemId: itemId! } });
    const stop = appAtomRegistry.subscribe(
      stream,
      (value) => {
        if (value._tag === "Failure") lifetime.abort();
      },
      { immediate: true },
    );
    const timer = setInterval(() => {
      void write(new Blob(["\n"]), "more", 0).catch(() => lifetime.abort());
    }, 16_000);
    if (!signal.aborted)
      await new Promise<void>((end) =>
        signal.addEventListener("abort", () => end(), { once: true }),
      );
    clearInterval(timer);
    stop();
    return;
  }

  if (op === "history" && scope.hasCursor(target)) {
    const result = await runAtomCommand(
      appAtomRegistry,
      threadHistory,
      { environmentId, input: { threadId, cursor: target } },
      options,
    );
    if (result._tag === "Success" && scope.hasCursor(target)) {
      const page = await scope.history(result.value, signal);
      if (scope.hasCursor(target))
        return write(new Blob([encodeTeamPacket(encodeHistory(page))]), "done");
    }
  } else if (op === "item" && itemId) {
    const result = await executeAtomQuery(
      appAtomRegistry,
      orchestrationEnvironment.turnItem({
        environmentId,
        input: { threadId, itemId, revision: "live" },
      }),
      { ...options, refresh: true },
    );
    if (result._tag === "Success" && scope.item(target, false) === itemId) {
      const item = result.value.item;
      if (item && item.id !== itemId) throw new Error("Wrong item");
      const detail = { item: item && scope.remember(item) };
      return write(new Blob([encodeTeamPacket(encodeDetail(detail))]), "done");
    }
  } else if (op === "attachment") {
    const resource = scope.asset(target);
    if (
      resource &&
      (resource._tag !== "media-file" ||
        readEnvironmentScope(environmentId, AuthFilesystemReadScope))
    ) {
      const response = await openThreadAsset(
        ref,
        resource,
        signal,
        PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
      );
      if (response && scope.asset(target) === resource) {
        const size = Number(response.headers.get("content-length"));
        if (response.body && size > chunkSize && !response.headers.get("content-encoding")) {
          // A direct T3 upload can be 2 GiB. Keep at most one upload chunk in memory
          // and stop reading from the owner if the viewer closes the preview.
          const body = response.body.getReader();
          let sent = 0;
          let parts: Uint8Array<ArrayBuffer>[] = [];
          let buffered = 0;
          try {
            while (sent < size && scope.asset(target) === resource) {
              const { done, value } = await body.read();
              if (done || sent + buffered + value.length > size)
                throw new Error("Incomplete attachment");
              parts.push(value);
              buffered += value.byteLength;
              if (buffered >= chunkSize || sent + buffered === size) {
                sent += buffered;
                await write(new Blob(parts), sent === size ? "done" : "more", size);
                parts = [];
                buffered = 0;
              }
            }
          } finally {
            await body.cancel();
          }
          if (sent === size) return;
        } else {
          const bytes = await response.blob();
          if (
            bytes.size <= PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES &&
            scope.asset(target) === resource
          )
            return write(bytes, "done");
        }
      } else {
        await response?.body?.cancel();
      }
    }
  }
  await write(new Blob(), "error");
}

export function hostThreadRead(read: ThreadReadNotice) {
  if (read.op === "close") {
    pending.get(read.ticket)?.abort();
    return;
  }
  if (pending.has(read.ticket)) return;
  const lifetime = new AbortController();
  pending.set(read.ticket, lifetime);
  void answer()
    .catch(() => undefined)
    .finally(() => {
      pending.delete(read.ticket);
      lifetime.abort();
    });

  async function answer() {
    const host = read.op === "stream" ? await openHost(read, lifetime) : hosts.get(read.readId);
    if (!host || host.id !== read.id || lifetime.signal.aborted || !allowed(host)) return;
    const subagents = read.subagents ?? [];
    if (
      subagents.length !== host.subagents.length ||
      subagents.some((id, i) => id !== host.subagents[i])
    )
      return;
    const cancel = () => lifetime.abort();
    if (lifetime !== host.lifetime)
      host.lifetime.signal.addEventListener("abort", cancel, { once: true });
    try {
      await serve(host, read, lifetime);
    } catch {
      if (!lifetime.signal.aborted && allowed(host))
        await responseWriter(
          host,
          read.ticket,
          lifetime,
        )(new Blob(), "error").catch(() => undefined);
    } finally {
      host.lifetime.signal.removeEventListener("abort", cancel);
    }
  }
}
