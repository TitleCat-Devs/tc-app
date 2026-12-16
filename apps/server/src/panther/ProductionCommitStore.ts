import type { PantherProductionLinkEvent, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

const encodeUrls = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.sliding<PantherProductionLinkEvent>(64);
  return {
    nextChange: (threadId: ThreadId) =>
      Stream.fromPubSub(changes).pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.runHead,
        Effect.timeoutOption("25 seconds"),
        Effect.map(Option.flatten),
        Effect.map(Option.getOrNull),
      ),
    list: (threadId: ThreadId) =>
      sql<{ url: string; replacedBy: string | null }>`
        SELECT url, replaced_by AS replacedBy
        FROM panther_production_commit_links
        WHERE thread_id = ${threadId} AND removed = 0
        ORDER BY rowid DESC
      `,
    update: (
      threadId: ThreadId,
      urls: ReadonlyArray<string>,
      removals: ReadonlyArray<string>,
      replacements: ReadonlyArray<{ oldUrl: string; newUrl: string }>,
      restoreRemoved = true,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`
        INSERT INTO panther_production_commit_links (thread_id, url, removed)
        SELECT ${threadId}, value, 1 FROM json_each(${encodeUrls(removals)}) WHERE TRUE
        ON CONFLICT (thread_id, url) DO UPDATE SET removed = 1, replaced_by = NULL
      `;
            yield* sql`
        UPDATE panther_production_commit_links SET replaced_by = NULL
        WHERE thread_id = ${threadId}
          AND replaced_by IN (SELECT value FROM json_each(${encodeUrls(removals)}))
      `;
            yield* sql`
        INSERT INTO panther_production_commit_links (thread_id, url)
        SELECT ${threadId}, value FROM json_each(${encodeUrls(urls)})
        WHERE EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads
          WHERE thread_id = ${threadId} AND deleted_at IS NULL
        )
        ON CONFLICT (thread_id, url) DO UPDATE SET removed = 0 WHERE ${restoreRemoved ? 1 : 0} = 1
      `;
            for (const { oldUrl, newUrl } of replacements) {
              yield* sql`
          WITH RECURSIVE replacements(url) AS (
            VALUES (${newUrl})
            UNION
            SELECT links.replaced_by FROM panther_production_commit_links AS links
            JOIN replacements ON links.url = replacements.url
            WHERE thread_id = ${threadId} AND replaced_by IS NOT NULL
          )
          UPDATE panther_production_commit_links SET replaced_by = ${newUrl}
          WHERE thread_id = ${threadId} AND url = ${oldUrl} AND removed = 0
            AND NOT EXISTS (SELECT 1 FROM replacements WHERE url = ${oldUrl})
            AND EXISTS (SELECT 1 FROM panther_production_commit_links
              WHERE thread_id = ${threadId} AND url = ${newUrl} AND removed = 0)
        `;
            }
          }),
        )
        .pipe(
          Effect.tap(() =>
            PubSub.publish(changes, { type: "production-links.updated" as const, threadId }),
          ),
        ),
    legacyPushOutput: (threadId: ThreadId) =>
      sql<{ input: string; output: string }>`
        SELECT json_extract(payload_json, '$.input') AS input,
          json_extract(payload_json, '$.output') AS output
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId} AND type = 'command_execution'
          AND status = 'completed' AND json_type(payload_json, '$.output') = 'text'
          AND NOT EXISTS (SELECT 1 FROM panther_production_commit_links WHERE thread_id = ${threadId})
          AND instr(json_extract(payload_json, '$.input'), 'push') > 0
          AND length(json_extract(payload_json, '$.input')) <= 32768
          AND length(json_extract(payload_json, '$.output')) <= 65536
        ORDER BY ordinal DESC, turn_item_id DESC
        LIMIT 100
      `,
  };
});

export class ProductionCommitStore extends Context.Service<
  ProductionCommitStore,
  Effect.Success<typeof make>
>()("t3/panther/ProductionCommitStore") {}

export const layer = Layer.effect(ProductionCommitStore, make);
