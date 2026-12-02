import { sql } from "drizzle-orm";

import { getDatabase, type Database } from "@/db";

/** Whether the database answers. Screens call this rather than importing the database (D20). */
export async function isDatabaseHealthy(connect: () => Database = getDatabase): Promise<boolean> {
  try {
    await connect().execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}
