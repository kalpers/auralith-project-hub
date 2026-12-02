import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
  // Account links carry their token in the fragment; no page passes its address on (Phase 2).
  headers: async () => [
    { source: "/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
  ],
};

export default nextConfig;
