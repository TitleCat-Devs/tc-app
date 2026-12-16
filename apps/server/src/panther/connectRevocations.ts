import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export function connectRevocations(sql: SqlClient.SqlClient) {
  return {
    isRevoked: (key: string) =>
      sql`SELECT 1 FROM panther_revoked_connect_devices WHERE proof_key_thumbprint = ${key}`.pipe(
        Effect.map((rows) => rows.length > 0),
      ),
    remember: (key: string) =>
      sql`INSERT OR IGNORE INTO panther_revoked_connect_devices VALUES (${key})`,
    rememberAllExcept: (keep: string | null) =>
      sql`
        INSERT OR IGNORE INTO panther_revoked_connect_devices
        SELECT proof_key_thumbprint FROM auth_connect_devices
        WHERE proof_key_thumbprint IS NOT ${keep}
        UNION
        SELECT proof_key_thumbprint FROM auth_pairing_links
        WHERE proof_key_thumbprint IS NOT NULL AND proof_key_thumbprint IS NOT ${keep}
          AND revoked_at IS NULL AND consumed_at IS NULL
        UNION
        SELECT proof_key_thumbprint FROM auth_sessions
        WHERE subject = 'cloud-connect' AND proof_key_thumbprint IS NOT NULL
          AND proof_key_thumbprint IS NOT ${keep} AND revoked_at IS NULL
      `,
    clear: (key: string) =>
      sql`DELETE FROM panther_revoked_connect_devices WHERE proof_key_thumbprint = ${key}`,
  };
}
