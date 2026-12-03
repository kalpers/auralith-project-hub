"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type LiveState = "connecting" | "open" | "closed";

/**
 * Keeps a list or item screen current (D17, D19). Events carry IDs only; the screen is read again
 * through the normal read path. After a gap the browser reconnects and the screen is read again.
 * When access ends the stream closes and the screen is read again, which then shows "not found".
 */
export function LiveRefresh({ topic }: { topic: { project: string } | { item: string } }) {
  const router = useRouter();
  const [state, setState] = useState<LiveState>("connecting");
  const query = "project" in topic ? `project=${topic.project}` : `item=${topic.item}`;

  useEffect(() => {
    const source = new EventSource(`/api/live?${query}`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let opened = false;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => router.refresh(), 150);
    };
    source.onopen = () => {
      // A reconnect may have missed events.
      if (opened) refresh();
      opened = true;
      setState("open");
    };
    source.onmessage = (event) => {
      let message: { type?: string };
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type === "access.lost") {
        source.close();
        setState("closed");
        router.refresh();
        return;
      }
      refresh();
    };
    source.onerror = () => {
      setState(source.readyState === EventSource.CLOSED ? "closed" : "connecting");
    };
    return () => {
      clearTimeout(timer);
      source.close();
    };
  }, [query, router]);

  return <span hidden data-testid="live" data-state={state} />;
}
