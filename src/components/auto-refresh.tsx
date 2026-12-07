"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Reads the screen again every few seconds while something runs, such as a bulk edit (D29), or every
 * few minutes while a dashboard's tab is visible (Phase 16 D16).
 */
export function AutoRefresh({ seconds = 2, whileVisible = false }: { seconds?: number; whileVisible?: boolean }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (whileVisible && document.visibilityState !== "visible") return;
      router.refresh();
    }, seconds * 1000);
    return () => clearInterval(timer);
  }, [router, seconds, whileVisible]);
  return null;
}
