import type { NextConfig } from "next";

import { STATIC_SECURITY_HEADERS } from "./src/http/security-headers";
import { buildOutput, devAllowedOrigins } from "./src/config/tooling-env";

const nextConfig: NextConfig = {
  allowedDevOrigins: devAllowedOrigins(),
  // The production image's self-contained server (Phase 22 D1).
  output: buildOutput(),
  // Referrer-Policy no-referrer: account links carry their token in the fragment, and no page passes
  // its address on (Phase 2). The rest are Phase 20 D18. The Content Security Policy needs a nonce
  // per request, so `src/proxy.ts` sets it.
  headers: async () => [{ source: "/:path*", headers: STATIC_SECURITY_HEADERS }],
};

export default nextConfig;
