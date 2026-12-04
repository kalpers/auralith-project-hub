/**
 * Starts background work in the web process (Phase 2 D15). Next.js also compiles startup code for
 * its Edge runtime. The check and the import stay together so that build leaves the worker out.
 */
export async function startBackgroundWork(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startBackgroundWorker } = await import("../infrastructure/background/worker");
    startBackgroundWorker();
    const { allowLongUploads } = await import("../infrastructure/files/long-uploads");
    allowLongUploads();
  }
}
