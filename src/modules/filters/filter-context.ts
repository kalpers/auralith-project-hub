import { eq } from "drizzle-orm";

import { organizations } from "@/db/schema";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";
import { localDayAndHour } from "@/modules/notifications/notification-rules";
import type { AuthorizedUser } from "@/modules/permissions/authorize";
import { searchLanguage } from "@/modules/search/entries";

import type { FilterContext } from "./compile";

/** What the filter language needs to know about the reader and the organization (D4, D6). */
export async function filterContext(
  tx: Transaction,
  user: Pick<AuthorizedUser, "id" | "organizationId">,
  lenient: boolean,
  now = new Date(),
): Promise<FilterContext> {
  const [org] = await tx
    .select({ timeZone: organizations.timeZone })
    .from(organizations)
    .where(eq(organizations.id, user.organizationId));
  return {
    tx,
    userId: user.id,
    organizationId: user.organizationId,
    timeZone: org.timeZone,
    today: localDayAndHour(now, org.timeZone).day,
    language: await searchLanguage(tx, user.organizationId),
    lenient,
  };
}
