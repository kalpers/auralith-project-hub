"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { buttonClass } from "@/components/button-kinds";

/** Runs the list again. The cross-project list doesn't update live (D15). */
export function RefreshButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => start(() => router.refresh())}
      className={buttonClass("secondary")}
    >
      <RefreshCw aria-hidden size={16} />
      {pending ? "Refreshing" : "Refresh"}
    </button>
  );
}
