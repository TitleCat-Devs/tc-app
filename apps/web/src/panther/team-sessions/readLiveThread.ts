import { followLinkedThread, type LinkedThreadView } from "@t3tools/client-runtime/linked-thread";
import {
  applyCommandOutputFrame,
  EMPTY_COMMAND_OUTPUT,
} from "@t3tools/client-runtime/state/command-output";
import {
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2GetTurnItemResult,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { randomUUID } from "../../lib/utils";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import type { TurnItemSource } from "../../components/chat/timelineRowContext";
import { openTitlecatStream } from "../titlecat/titlecatAdmin";
import type { ThreadReadNotice } from "./threadReadNotice";

class ThreadReadFailure extends Schema.TaggedError<ThreadReadFailure>()("ThreadReadFailure", {
  message: Schema.String,
}) {}
const failed = (message: string) => new ThreadReadFailure({ message });

const decodeItem = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationV2ThreadStreamItem));
const decodePage = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage));
const decodeDetail = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2GetTurnItemResult));
const decodeFrame = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2CommandOutputFrame),
);

export type TeamReader = ReturnType<typeof readLiveThread>;

export function readLiveThread(id: string, lifetime: AbortSignal, onWithdrawn: () => void) {
  const transfers = Semaphore.makeUnsafe(4);
  const readId = randomUUID().replaceAll("-", "");
  async function request(
    op: Exclude<ThreadReadNotice["op"], "close">,
    target: string,
    signal: AbortSignal,
  ) {
    const response = await openTitlecatStream(
      "/api/sessions/read-live",
      AbortSignal.any([signal, lifetime]),
      { id, readId, op, target },
    );
    if (!response.ok || response.status === 204 || !response.body) {
      if (
        !lifetime.aborted &&
        (response.status === 403 ||
          response.status === 404 ||
          (response.status === 400 && op === "stream"))
      )
        onWithdrawn();
      throw failed("The original thread is unavailable.");
    }
    return response;
  }

  const lines = (op: "stream" | "command", target: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const controller = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (current) => Effect.sync(() => current.abort()),
        );
        const response = yield* Effect.tryPromise({
          try: (signal) => request(op, target, AbortSignal.any([signal, controller.signal])),
          catch: () => failed("The original thread is unavailable."),
        });
        return Stream.fromReadableStream({
          evaluate: () => response.body!,
          onError: () => failed("The connection to the original thread ended."),
        }).pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.filter((line) => !!line.trim()),
        );
      }),
    );

  const detail = Atom.family((key: string) => {
    const [itemId] = JSON.parse(key) as [string, string];
    return Atom.make(
      Effect.tryPromise({
        try: async (signal) => decodeDetail(await (await request("item", itemId, signal)).json()),
        catch: () => failed("Couldn’t load this item."),
      }),
    ).pipe(Atom.setIdleTTL(0));
  });
  const commands = Atom.family((itemId: string) =>
    Atom.make(
      lines("command", itemId).pipe(
        Stream.map((line) => decodeFrame(line)),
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
    source,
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
    follow(update: (view: LinkedThreadView) => void, previous: LinkedThreadView | null) {
      return Effect.runPromise(
        followLinkedThread({
          items: lines("stream", "").pipe(Stream.map((line) => decodeItem(line))),
          historyPage: (cursor) =>
            Effect.tryPromise({
              try: async (signal) =>
                decodePage(await (await request("history", cursor, signal)).json()),
              catch: () => failed("Couldn’t load earlier turns."),
            }),
          previous,
        }).pipe(
          Stream.runForEach((view) =>
            Effect.sync(() => {
              if (!lifetime.aborted && view.thread.projection) update(view);
            }),
          ),
        ),
        { signal: lifetime },
      );
    },
  };
}
