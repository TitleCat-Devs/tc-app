import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const latest = 4;

export const hasPendingPantherMigrations = Effect.fn("Panther.hasPendingMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`SELECT 1 FROM sqlite_schema WHERE name = 'panther_migrations'`;
  if (!tables.length) return true;
  const [row] = yield* sql<{ readonly id: number | null }>`
    SELECT MAX(id) AS id FROM panther_migrations
  `;
  return (row?.id ?? 0) < latest;
});

export const runPantherMigrations = Effect.fn("Panther.runMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`CREATE TABLE IF NOT EXISTS panther_migrations (id INTEGER PRIMARY KEY)`;
      const rows = yield* sql<{ readonly id: number }>`SELECT id FROM panther_migrations`;
      const applied = new Set(rows.map(({ id }) => id));
      if (!applied.has(1)) {
        yield* sql`
          CREATE TABLE IF NOT EXISTS panther_production_commit_links (
            thread_id TEXT NOT NULL,
            url TEXT NOT NULL,
            PRIMARY KEY (thread_id, url)
          )
        `;
        yield* sql`INSERT INTO panther_migrations (id) VALUES (1)`;
      }
      if (!applied.has(2)) {
        yield* sql`
          CREATE TABLE IF NOT EXISTS panther_revoked_connect_devices (
            proof_key_thumbprint TEXT PRIMARY KEY
          )
        `;
        yield* sql`INSERT INTO panther_migrations (id) VALUES (2)`;
      }
      if (!applied.has(3)) {
        yield* sql`ALTER TABLE panther_production_commit_links ADD COLUMN replaced_by TEXT`;
        yield* sql`INSERT INTO panther_migrations (id) VALUES (3)`;
      }
      if (!applied.has(4)) {
        yield* sql`ALTER TABLE panther_production_commit_links ADD COLUMN removed INTEGER NOT NULL DEFAULT 0`;
        yield* sql`INSERT INTO panther_migrations (id) VALUES (4)`;
      }
      const ledger = yield* sql`SELECT 1 FROM sqlite_schema WHERE name = 'effect_sql_migrations'`;
      if (ledger.length) {
        // Panther .8 used this upstream slot. The original table is already adopted above.
        yield* sql`
          DELETE FROM effect_sql_migrations
          WHERE migration_id = 136 AND name = 'PantherProductionCommitLinks'
        `;
      }
    }),
  );
});
