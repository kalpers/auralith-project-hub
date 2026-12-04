import { z } from "zod";

import type { FileStorageService } from "@/infrastructure/files/file-storage";
import type { OutboxHandlers } from "@/infrastructure/outbox/dispatch-outbox";

/** Only the random key, which nothing uses any more (Phase 11 D14). Never a name or checksum. */
export const fileEventDefinitions = {
  "files.object-released": z.strictObject({ key: z.uuid() }),
};

/** Removes stored bytes after the transaction that let go of them, with the outbox's retries. */
export function createFileHandlers(storage: FileStorageService): OutboxHandlers {
  return {
    "files.object-released": ({ payload }) => storage.remove(String(payload.key)),
  };
}
