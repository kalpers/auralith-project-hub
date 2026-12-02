import { logger } from "@/infrastructure/logging/logger";

/**
 * Runs work repeatedly, never overlapping with itself. A failure is logged and the next run goes
 * ahead. Work that says more is waiting runs again at once. Returns a function that stops it.
 */
export function repeat(name: string, work: () => Promise<boolean | void>, intervalMs: number): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  const run = async () => {
    let more = false;
    try {
      more = (await work()) === true;
    } catch (error) {
      logger.error("Background work failed", { event: name, error });
    }
    if (!stopped) timer = setTimeout(run, more ? 0 : intervalMs).unref();
  };
  void run();

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
