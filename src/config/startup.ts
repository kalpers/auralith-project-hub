/**
 * Starts background work in the web process (Phase 2 D15). Next.js also compiles startup code for
 * its Edge runtime. The check and the import stay together so that build leaves the worker out.
 */
export async function startBackgroundWork(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Phase 23 D3: settings that are wrong, such as an unreadable GitHub key, stop the start, rather
    // than fail on every delivery later.
    const { getGitHubSettings } = await import("./runtime");
    getGitHubSettings();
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
