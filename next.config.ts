import type { NextConfig } from "next";

import { devAllowedOrigins } from "./src/config/tooling-env";

const nextConfig: NextConfig = {
  allowedDevOrigins: devAllowedOrigins(),
  // Account links carry their token in the fragment; no page passes its address on (Phase 2).
  headers: async () => [
    { source: "/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
  ],
};

export default nextConfig;
