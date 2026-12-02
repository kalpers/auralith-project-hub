import { describe, expect, it } from "vitest";

import { buttonClass, kindFor } from "./button-kinds";

describe("button kinds", () => {
  it.each([
    ["Deactivate", "danger"],
    ["Anonymize", "danger"],
    ["Remove administrator", "danger"],
    ["Remove two-step sign-in", "danger"],
    ["Turn off two-step sign-in", "danger"],
    ["Make a password reset", "danger"],
    ["Sign out everywhere else", "danger"],
    ["Dismiss", "secondary"],
    ["End session", "secondary"],
    ["Unlock", "secondary"],
    ["Send me a test email", "secondary"],
    ["Make new recovery codes", "secondary"],
    ["Save", "primary"],
    ["Invite", "primary"],
    ["Turn on two-step sign-in", "primary"],
    ["Make administrator", "primary"],
  ])("%s looks %s", (words, kind) => {
    expect(kindFor(words)).toBe(kind);
  });

  it("use only theme tokens", () => {
    expect(buttonClass("primary")).toContain("bg-accent text-on-accent");
    expect(buttonClass("danger", "w-full")).toMatch(/text-danger .*w-full$/);
  });
});
