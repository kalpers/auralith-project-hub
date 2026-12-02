"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/**
 * A button that shows a list of links and buttons (Phase 3, D10, D13). The disclosure pattern rather than
 * an ARIA menu: Tab moves through the items, Escape or a click outside closes it and focus returns.
 */
export function Menu({
  label,
  button,
  children,
  align = "end",
  buttonClassName,
}: {
  /** The accessible name of the button. */
  label: string;
  /** What the button shows; the label if not given. */
  button?: ReactNode;
  children: ReactNode;
  align?: "start" | "end";
  buttonClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocus);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={button ? label : undefined}
        onClick={() => setOpen((value) => !value)}
        className={buttonClassName}
      >
        {button ?? label}
      </button>
      <div
        id={id}
        hidden={!open}
        // Following a link or pressing a plain button closes it. A form's own button doesn't, so its
        // answer stays in view.
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('a, button[type="button"]:not([aria-expanded])')) setOpen(false);
        }}
        className={`absolute top-full z-40 mt-1 min-w-56 rounded-lg border border-line bg-raised p-1 shadow-lg ${
          align === "end" ? "right-0" : "left-0"
        }`}
      >
        {children}
      </div>
    </div>
  );
}

export function MenuHeading({ children }: { children: ReactNode }) {
  return <p className="px-3 pt-2 pb-1 text-xs font-semibold tracking-wide text-muted uppercase">{children}</p>;
}

export function MenuDivider() {
  return <hr className="my-1 border-line" />;
}
