"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Reads the screen again every few seconds while work in the background goes on (Phase 19 D9). */
export function PollRefresh({ seconds = 3 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(timer);
  }, [router, seconds]);
  return null;
}
