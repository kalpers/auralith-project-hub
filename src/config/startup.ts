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
    // Phase 20 D15: without a trusted proxy, a client reaching the site from elsewhere could choose
    // the address its limits count against.
    const { clientAddressMayBeForged } = await import("./runtime");
    if (clientAddressMayBeForged()) {
      const { logger } = await import("../infrastructure/logging/logger");
      logger.warn(
        "TRUSTED_PROXY_HOPS is 0 but APP_BASE_URL is not on this machine; set it to the number of proxies in front",
      );
    }
  }
}
