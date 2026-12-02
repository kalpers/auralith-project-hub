import { parseArgs } from "node:util";

import { z } from "zod";

import { appUrl } from "../config/runtime";
import { loadLocalEnv } from "../config/tooling-env";
import { closeDatabase, getDatabase, type Database } from "../db";
import { AppError } from "../infrastructure/errors/app-error";
import { logger } from "../infrastructure/logging/logger";

/**
 * Runs a command that makes a link, and prints the link to the terminal. The link is not logged.
 */
export function runLinkCommand(
  usage: string,
  refusal: string,
  work: (database: Database, values: Record<string, string | boolean | undefined>) => Promise<string>,
): void {
  async function main() {
    const { values } = parseArgs({
      options: {
        email: { type: "string" },
        name: { type: "string" },
        "remove-two-step": { type: "boolean" },
      },
    });
    loadLocalEnv();
    try {
      const path = await work(getDatabase(), values);
      process.stdout.write(`Open this link. It works once:\n${appUrl(path)}\n`);
    } finally {
      await closeDatabase();
    }
  }

  main().catch((error: unknown) => {
    process.exitCode = 1;
    if (error instanceof z.ZodError || (error as { code?: string }).code?.startsWith("ERR_PARSE")) {
      process.stderr.write(`Usage: ${usage}\n`);
    } else if (error instanceof AppError) {
      process.stderr.write(`${refusal}\n`);
    } else {
      logger.error("Command failed", { error });
    }
  });
}
