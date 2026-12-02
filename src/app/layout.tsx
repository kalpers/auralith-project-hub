import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { PRODUCT_NAME } from "@/config/product";
import { loadAppearance } from "@/http/appearance";

import "./globals.css";

export const metadata: Metadata = {
  title: { default: PRODUCT_NAME, template: `%s · ${PRODUCT_NAME}` },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "light dark",
};

/**
 * The mode is written here on the server, and CSS follows the device for "system" (Phase 3, D2), so
 * no script runs before the page draws.
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  const appearance = await loadAppearance();
  return (
    <html lang="en" data-theme={appearance}>
      <body className="min-h-screen bg-canvas text-fg antialiased">
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-accent px-3 py-2 font-medium text-on-accent focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
        >
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
