import { defineConfig } from "drizzle-kit";

// `npm run db:generate` only needs schema + out. `npm run db:studio` also needs
// the local database file, which scripts/studio.js passes in LOCAL_DB_PATH.
const localDbPath = process.env.LOCAL_DB_PATH;

export default defineConfig({
  dialect: "sqlite",
  schema: "./worker/lib/schema.ts",
  out: "./migrations",
  verbose: true,
  strict: true,
  ...(localDbPath ? { dbCredentials: { url: localDbPath } } : {}),
});
