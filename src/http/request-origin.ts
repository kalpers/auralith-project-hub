import { appUrl } from "@/config/runtime";
import { AppError } from "@/infrastructure/errors/app-error";

/** Refuses changes sent from another site. */
export function assertSameOrigin(headers: Headers): void {
  if (headers.get("origin") !== new URL(appUrl("/")).origin) throw new AppError("forbidden");
}

/** A path on this site, or the home page. */
export function safeReturnPath(value: string | undefined): string {
  if (!value || !/^\/(?![/\\])[^\\\p{C}]*$/u.test(value)) return "/";
  const base = "http://local.invalid";
  const url = new URL(value, base);
  return url.origin === base ? `${url.pathname}${url.search}` : "/";
}
