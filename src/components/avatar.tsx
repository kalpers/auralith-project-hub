import { initialsOf } from "./initials";

/**
 * A person's initials on a soft circle, over their photo when they have one (Phase 17 D15).
 * Decorative: the name is always beside it or in the label, so the photo has no text alternative.
 * The initials stay underneath, so a photo that fails to load leaves them.
 */
export function Avatar({ name, size = 32, photo }: { name: string; size?: number; photo?: string | null }) {
  const style = { width: size, height: size, fontSize: Math.round(size * 0.4) };
  // Drawn by CSS, so the initials never become part of a button's or link's name.
  return (
    <span
      aria-hidden
      style={style}
      data-initials={initialsOf(name)}
      className="relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-accent-soft font-semibold text-accent after:content-[attr(data-initials)]"
    >
      {photo && (
        // eslint-disable-next-line @next/next/no-img-element -- an authorized route, not an optimizable asset
        <img src={photo} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
      )}
    </span>
  );
}
