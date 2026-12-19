import { followLinkedThread, type LinkedThreadView } from "@t3tools/client-runtime/linked-thread";
import {
  applyCommandOutputFrame,
  EMPTY_COMMAND_OUTPUT,
} from "@t3tools/client-runtime/state/command-output";
import { prependThreadHistory } from "@t3tools/client-runtime/state/thread-stream";
import {
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2GetTurnItemResult,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadStreamItem,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import type { TurnItemSource } from "../../components/chat/timelineRowContext";
import { randomUUID } from "../../lib/utils";
import { parseSharedPacket } from "../capture/sharedQuotes";
import { readArchivePacket } from "../capture/threadArchiveApi";
import { openTitlecatStream } from "../titlecat/titlecatAdmin";
import type { ThreadReadNotice } from "./threadReadNotice";

class ThreadReadFailure extends Schema.TaggedError<ThreadReadFailure>()("ThreadReadFailure", {
  message: Schema.String,
}) {}
const failed = (message: string) => new ThreadReadFailure({ message });

const decodeItem = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ThreadStreamItem));
const decodePage = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage));
const decodeDetail = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2GetTurnItemResult));
const decodeFrame = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2CommandOutputFrame));

function lines(response: Response) {
  return Stream.fromReadableStream({
    evaluate: () => response.body!,
    onError: () => failed("The connection to the original thread ended."),
  }).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => !!line.trim()),
  );
}

export type TeamReader = ReturnType<typeof readTeamThread>;

export function readTeamThread(
  id: string,
  lifetime: AbortSignal,
  onInvalidated: () => void,
  archiveVersion?: number,
  subagents: readonly ThreadId[] = [],
) {
  const transfers = Semaphore.makeUnsafe(4);
  const readId = randomUUID().replaceAll("-", "");
  async function request(
    op: Exclude<ThreadReadNotice["op"], "close">,
    target: string,
    signal?: AbortSignal,
  ) {
    const active = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
    const response =
      archiveVersion === undefined
        ? await openTitlecatStream("/api/sessions/read-live", active, {
            id,
            readId,
            op,
            target,
            ...(subagents.length && { subagents }),
          })
        : await readArchivePacket(id, archiveVersion, op, target, active, subagents);
    active.throwIfAborted();
    if (!response.ok || response.status === 204 || !response.body) {
      if (
        response.status === 403 ||
        response.status === 404 ||
        (archiveVersion === undefined
          ? response.status === 400 && op === "stream"
          : response.status === 409)
      )
        onInvalidated();
      throw failed("The original thread is unavailable.");
    }
    return response;
  }

  let snapshotSequence: number | null = null;
  let archivedSequence: number | null = null;
  const historyCache = new Map<string, OrchestrationV2ThreadHistoryPage>();
  const loadPage = async (cursor: string, signal: AbortSignal) => {
    const cached = historyCache.get(cursor);
    if (cached) return cached;
    const page = decodePage(
      parseSharedPacket(await (await request("history", cursor, signal)).text()),
    );
    return archivedSequence === null ? page : { ...page, snapshotSequence: archivedSequence };
  };
  async function* searchHistory(cursor: string, signal: AbortSignal) {
    const sequence = snapshotSequence;
    let next: string | null = cursor;
    while (next !== null) {
      signal.throwIfAborted();
      const page = await loadPage(next, signal);
      signal.throwIfAborted();
      if (sequence !== snapshotSequence) return;
      historyCache.set(next, page);
      // A late match can reuse recent pages without retaining the whole transcript.
      if (historyCache.size > 4) historyCache.delete(historyCache.keys().next().value!);
      yield page.items;
      next = page.nextCursor !== next ? page.nextCursor : null;
    }
  }

  const commandLines = (target: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const controller = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (current) => Effect.sync(() => current.abort()),
        );
        const response = yield* Effect.tryPromise({
          try: (signal) => request("command", target, AbortSignal.any([signal, controller.signal])),
          catch: () => failed("The original thread is unavailable."),
        });
        return lines(response);
      }),
    );

  const detail = Atom.family((key: string) => {
    const [itemId] = JSON.parse(key) as [string, string];
    return Atom.make(
      Effect.tryPromise({
        try: async (signal) =>
          decodeDetail(parseSharedPacket(await (await request("item", itemId, signal)).text())),
        catch: () => failed("Couldn’t load this item."),
      }),
    ).pipe(Atom.setIdleTTL(0));
  });
  const commands = Atom.family((itemId: string) =>
    Atom.make(
      commandLines(itemId).pipe(
        Stream.map((line) => decodeFrame(parseSharedPacket(line))),
        Stream.scan(() => EMPTY_COMMAND_OUTPUT, applyCommandOutputFrame),
        Stream.filter((view) => view !== EMPTY_COMMAND_OUTPUT),
      ),
    ).pipe(Atom.setIdleTTL(0)),
  );
  const source: TurnItemSource = {
    detail: ({ itemId, revision }) => detail(JSON.stringify([itemId, revision])),
    commandOutput: ({ itemId }) => commands(itemId),
  };

  return {
    readId,
    archiveVersion,
    source,
    searchHistory,
    async attachment(target: string, signal: AbortSignal) {
      return Effect.runPromise(
        transfers.withPermits(1)(
          Effect.tryPromise({
            try: async () => (await request("attachment", target, signal)).blob(),
            catch: () => failed("This attachment is unavailable."),
          }),
        ),
        { signal: AbortSignal.any([lifetime, signal]) },
      );
    },
    async follow(update: (view: LinkedThreadView) => void, current: () => LinkedThreadView | null) {
      const response = await request("stream", "");
      const saved =
        archiveVersion === undefined ? null : decodeItem(parseSharedPacket(await response.text()));
      if (saved && saved.kind !== "snapshot") throw failed("Missing thread snapshot.");
      archivedSequence = saved?.snapshotSequence ?? null;
      const previous = current();
      return Effect.runPromise(
        followLinkedThread({
          // followLinkedThread stops serving history when its item stream ends.
          items: (saved
            ? Stream.make(saved).pipe(Stream.concat(Stream.never))
            : lines(response).pipe(Stream.map((line) => decodeItem(parseSharedPacket(line))))
          ).pipe(
            Stream.tap((item) =>
              Effect.sync(() => {
                if (item.kind === "snapshot") {
                  historyCache.clear();
                  snapshotSequence = item.snapshotSequence;
                }
              }),
            ),
          ),
          historyPage: (cursor) =>
            Effect.tryPromise({
              try: (signal) => loadPage(cursor, signal),
              catch: () => failed("Couldn’t load earlier turns."),
            }),
          // Each reader has its own authorized cursor chain, even at the same sequence.
          // Start with no replayed events so T3 restores through the previous oldest row.
          previous: previous?.loadedHistory
            ? { ...previous, thread: { ...previous.thread, sequence: 0 } }
            : null,
        }).pipe(
          Stream.runForEach((view) =>
            Effect.sync(() => {
              const { projection, sequence, historyCursor } = view.thread;
              if (lifetime.aborted || !projection) return;
              const expected = subagents.at(-1);
              if (expected && projection.thread.id !== expected) return onInvalidated();
              const latest = current()?.thread;
              if (latest?.projection && latest.projection.thread.id !== projection.thread.id)
                return onInvalidated();
              if (!latest || sequence >= latest.sequence) return update(view);
              // A live answer can arrive just before the owner closes Panther. Only a
              // freshly authorized read of that same thread may fill in its older turns.
              if (!saved) return;
              const { visibleTurnItems: items, messages, subagents: agents } = projection;
              update({
                ...view,
                thread: prependThreadHistory(
                  latest,
                  { items, messages, subagents: agents },
                  historyCursor,
                ),
              });
            }),
          ),
        ),
        { signal: lifetime },
      );
    },
  };
}
