import { z } from "zod";

/** Trimmed and lowercased. */
export const emailInput = z.string().trim().toLowerCase().max(254).pipe(z.email());

/** No control characters, which could break an email or a log line. */
export const nameInput = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^\P{C}+$/u);
