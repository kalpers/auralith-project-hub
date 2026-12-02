import { sql } from "drizzle-orm";

import type { Database } from "@/db";

export async function isDatabaseHealthy(getDatabase: () => Database): Promise<boolean> {
  try {
    await getDatabase().execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}
