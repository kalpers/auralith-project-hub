"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { setAppearanceAction } from "@/app/account/actions";

import { menuItemClass } from "./menu-styles";

const CHOICES = [
  { value: "system", label: "Same as device", Icon: Monitor },
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
] as const;

type Appearance = (typeof CHOICES)[number]["value"];

/**
 * Light, dark, or the device's choice (Phase 3, D2). Saved on the account; shown at once by
 * switching the page's own attribute, then confirmed by the server.
 */
export function AppearanceChoice({ current, inline = false }: { current: Appearance; inline?: boolean }) {
  const router = useRouter();
  const [chosen, setChosen] = useState(current);
  const [message, setMessage] = useState("");
  const [, startTransition] = useTransition();

  // Shown at once; the server writes the same on the next page it sends.
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", chosen);
  }, [chosen]);

  function choose(value: Appearance) {
    setChosen(value);
    startTransition(async () => {
      const form = new FormData();
      form.set("appearance", value);
      const result = await setAppearanceAction({ status: "idle" }, form);
      setMessage(result.status === "failed" ? result.message : "");
      router.refresh();
    });
  }

  return (
    <div role="group" aria-label="Appearance" className={inline ? "flex flex-wrap gap-2" : ""}>
      {CHOICES.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          aria-pressed={chosen === value}
          onClick={() => choose(value)}
          className={
            inline
              ? `inline-flex min-h-9 items-center gap-2 rounded-md border px-3 py-1.5 text-sm ${
                  chosen === value ? "border-accent bg-accent-soft font-medium text-accent" : "border-control hover:bg-hover"
                }`
              : `${menuItemClass} ${chosen === value ? "font-semibold text-accent" : ""}`
          }
        >
          <Icon aria-hidden size={16} />
          {label}
        </button>
      ))}
      {message && <p role="alert" className="px-3 text-sm text-danger">{message}</p>}
    </div>
  );
}
