import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import { schema } from "./schema";
import type { Env } from "../env";

export type Db = DrizzleD1Database<typeof schema>;

/** Build a Drizzle client bound to the request's D1 binding. */
export function getDb(env: Pick<Env, "DB">): Db {
  return drizzle(env.DB, { schema });
}
