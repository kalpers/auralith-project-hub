import { getDatabase } from "@/db";
import { getMyAppearance, type Appearance } from "@/modules/auth/account";

import { getCurrentActor } from "./current-actor";

/** The signed-in person's light or dark choice, or the device's for anyone else (Phase 3, D2). */
export async function loadAppearance(): Promise<Appearance> {
  return getMyAppearance(getDatabase(), await getCurrentActor());
}
