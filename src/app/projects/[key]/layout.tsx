import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { getCurrentActor } from "@/http/current-actor";
import { currentProjectKey, pageKey } from "@/http/page-data";

/**
 * An old project key still leads to the project (1.7, Phase 18 D7): when the address holds a key the
 * project once had, and the reader can browse it, they are sent to the project under its current key.
 * For everyone else the key is like one that never existed (C1).
 */
export default async function ProjectKeyLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ key: string }>;
}) {
  const key = pageKey((await params).key);
  const actor = await getCurrentActor();
  if (actor) {
    const current = await currentProjectKey(actor, key);
    if (current && current !== key) redirect(`/projects/${current}`);
  }
  return children;
}
