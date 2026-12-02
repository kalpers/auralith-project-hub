"use client";

import { LogOut } from "lucide-react";
import { signOut } from "next-auth/react";

import { buttonClass } from "./button-kinds";

export function SignOutButton({ className }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={() => void signOut({ callbackUrl: "/sign-in" })}
      className={className ?? buttonClass("secondary")}
    >
      <LogOut aria-hidden size={16} />
      Sign out
    </button>
  );
}
