"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

type LiveState = "connecting" | "open" | "closed";

/**
 * Keeps a list or item screen current (D17, D19). Events carry IDs only; the screen is read again
 * through the normal read path. After a gap the browser reconnects and the screen is read again.
 * When access ends the stream closes and the screen is read again, which then shows "not found".
 *
 * A board or backlog passes `onItem` to read just the changed item again (Phase 8 D23); when it
 * returns false, the whole screen is read again instead.
 */
export function LiveRefresh({
  topic,
  onItem,
  minInterval = 0,
}: {
  topic: { project: string } | { item: string } | { user: "me" };
  onItem?: (itemId: string) => Promise<boolean>;
  /**
   * Reads the screen again at most this often, in milliseconds. Reports wait 10 seconds between
   * reads so a busy board doesn't rebuild them on every move (Phase 16 C3).
   */
  minInterval?: number;
}) {
  const router = useRouter();
  const [state, setState] = useState<LiveState>("connecting");
  const query =
    "project" in topic ? `project=${topic.project}` : "item" in topic ? `item=${topic.item}` : "user=me";
  const itemHandler = useRef(onItem);
  useEffect(() => {
    itemHandler.current = onItem;
  });

  useEffect(() => {
    const source = new EventSource(`/api/live?${query}`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let opened = false;
    let last = 0;
    const refresh = () => {
      clearTimeout(timer);
      const wait = Math.max(150, last + minInterval - Date.now());
      timer = setTimeout(() => {
        last = Date.now();
        router.refresh();
      }, wait);
    };
    source.onopen = () => {
      // A reconnect may have missed events.
      if (opened) refresh();
      opened = true;
      setState("open");
    };
    source.onmessage = (event) => {
      let message: { type?: string; itemId?: string };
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
      const handle = itemHandler.current;
      if (message.type === "item.changed" && message.itemId && handle) {
        const itemId = message.itemId;
        void handle(itemId).then(
          (handled) => {
            if (!handled) refresh();
          },
          () => refresh(),
        );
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
  }, [query, router, minInterval]);

  return <span hidden data-testid="live" data-state={state} />;
}
