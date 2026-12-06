"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Reads the screen again every few seconds while something runs, such as a bulk edit (D29). */
export function AutoRefresh({ seconds = 2 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(timer);
  }, [router, seconds]);
  return null;
}
