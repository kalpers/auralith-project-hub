import { initialsOf } from "./initials";

/** A person's initials on a soft circle. Decorative: the name is always beside it or in the label. */
export function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  const style = { width: size, height: size, fontSize: Math.round(size * 0.4) };
  // Drawn by CSS, so the initials never become part of a button's or link's name.
  return (
    <span
      aria-hidden
      style={style}
      data-initials={initialsOf(name)}
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-accent-soft font-semibold text-accent after:content-[attr(data-initials)]"
    />
  );
}
