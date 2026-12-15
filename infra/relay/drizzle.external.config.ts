import { defineConfig } from "drizzle-kit";

const url = process.env.RELAY_POSTGRES_MIGRATION_URL;
if (!url) throw new Error("Set RELAY_POSTGRES_MIGRATION_URL to the Panther database.");

export default defineConfig({
  dialect: "postgresql",
  out: "./migrations/postgres",
  dbCredentials: { url },
  migrations: { table: "relay_migrations" },
});
