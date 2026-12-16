import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE panther_production_commit_links (
      thread_id TEXT NOT NULL,
      url TEXT NOT NULL,
      PRIMARY KEY (thread_id, url)
    )
  `;
});
