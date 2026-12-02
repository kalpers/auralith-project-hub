import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { getEnv } from "../config/env";
import * as schema from "./schema";

export type Database = PostgresJsDatabase<typeof schema>;

type Connection = { client: postgres.Sql; database: Database };

// Stored on globalThis so dev-server hot reloads reuse one connection pool.
const store = globalThis as typeof globalThis & { auralithProjectsConnection?: Connection };

/** The application database. Connections open on the first query. */
export function getDatabase(): Database {
  if (!store.auralithProjectsConnection) {
    const client = postgres(getEnv().DATABASE_URL, { max: 10, connect_timeout: 10 });
    store.auralithProjectsConnection = { client, database: drizzle(client, { schema }) };
  }

  return store.auralithProjectsConnection.database;
}

/** Closes the pool so short-lived processes can exit. */
export async function closeDatabase(): Promise<void> {
  const connection = store.auralithProjectsConnection;
  store.auralithProjectsConnection = undefined;
  await connection?.client.end();
}
