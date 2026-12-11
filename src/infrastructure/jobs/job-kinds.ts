import { rebalanceKinds } from "@/modules/boards/item-ranks";
import { codeHostJobKinds } from "@/modules/code-hosts/disconnect-job";
import { searchJobKinds } from "@/modules/search/entries";
import { statusMoveKinds } from "@/modules/workflows/status-move-job";
import { bulkEditKinds } from "@/workflows/bulk-edit";
import { deleteProjectJobKinds } from "@/workflows/delete-project";
import { importJobKinds } from "@/workflows/import-csv";
import { releaseJobKinds } from "@/workflows/release-version";

import type { JobKinds } from "./job-definitions";

/**
 * Every kind of background job this version runs. Later phases add theirs (bulk edit, import,
 * moves). The runner claims only these, so during an upgrade an older process never fails a job of
 * a kind it doesn't know (Phase 2 D15).
 */
export const jobKinds: JobKinds = {
  ...statusMoveKinds,
  ...rebalanceKinds,
  ...searchJobKinds,
  ...bulkEditKinds,
  ...releaseJobKinds,
  ...deleteProjectJobKinds,
  ...importJobKinds,
  ...codeHostJobKinds,
};
