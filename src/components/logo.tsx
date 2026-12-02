import { PRODUCT_NAME, PRODUCT_SHORT_NAME } from "@/config/product";

/**
 * The name mark (Phase 3, D6): three stacked cards drawn as outlines, and the name. Original
 * artwork; `src/app/icon.svg` is the same glyph for the browser tab.
 */
export function LogoGlyph({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden focusable="false">
      <rect width="32" height="32" rx="7" fill="var(--color-accent)" />
      <g
        fill="none"
        stroke="var(--color-on-accent)"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <rect x="8" y="15" width="16" height="9" rx="2" />
        <path d="M10 12.5h12M12 9.5h8" />
      </g>
    </svg>
  );
}

export function Logo({ size = "md" }: { size?: "md" | "lg" }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2 font-semibold tracking-tight">
      <LogoGlyph className={size === "lg" ? "h-9 w-9 shrink-0" : "h-7 w-7 shrink-0"} />
      {size === "lg" ? (
        <span className="text-2xl">{PRODUCT_NAME}</span>
      ) : (
        // On a phone the full name crowds out the top bar's buttons, so the short name stands in.
        // It may also be cut short, so a wide font never pushes the bar past the screen.
        <span className="truncate text-lg">
          <span className="sm:hidden">{PRODUCT_SHORT_NAME}</span>
          <span className="hidden sm:inline">{PRODUCT_NAME}</span>
        </span>
      )}
    </span>
  );
}
