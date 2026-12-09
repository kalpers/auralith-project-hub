import { describe, expect, it } from "vitest";

import {
  HOME_PROJECTS,
  isPhotoKind,
  orderMyProjects,
  photoPath,
  titleInput,
  visibleSbus,
} from "./home-rules";

describe("titleInput", () => {
  it("trims, collapses spaces and turns control characters into spaces", () => {
    expect(titleInput.parse("  Lead \n engineer\u0007 ")).toBe("Lead engineer");
  });
  it("treats nothing as no title", () => {
    expect(titleInput.parse("   ")).toBeNull();
  });
  it("allows 100 characters, not 101, counted as characters", () => {
    expect(titleInput.parse("é".repeat(100))).toBe("é".repeat(100));
    expect(titleInput.safeParse("a".repeat(101)).success).toBe(false);
    expect(titleInput.parse("😀".repeat(100))).toBe("😀".repeat(100));
  });
  it("normalizes to NFC", () => {
    expect(titleInput.parse("é")).toBe("é");
  });
});

describe("isPhotoKind", () => {
  it("accepts PNG, JPEG and WebP only", () => {
    expect(["image/png", "image/jpeg", "image/webp"].every(isPhotoKind)).toBe(true);
    expect(["image/svg+xml", "image/gif", "text/plain", "", null, undefined].some(isPhotoKind)).toBe(false);
  });
});

describe("photoPath", () => {
  it("carries the change time so a new photo is fetched again", () => {
    expect(photoPath("u1", new Date(5))).toBe("/api/people/u1/photo?v=5");
  });
});

describe("visibleSbus", () => {
  const sbus = [{ id: "a" }, { id: "b" }];
  it("shows all on the viewer's own profile", () => {
    expect(visibleSbus(sbus, { isMe: true, mayViewMembers: () => false })).toEqual(sbus);
  });
  it("shows only those whose members the viewer may see on another's", () => {
    expect(visibleSbus(sbus, { isMe: false, mayViewMembers: (id) => id === "b" })).toEqual([{ id: "b" }]);
    expect(visibleSbus(sbus, { isMe: false, mayViewMembers: () => false })).toEqual([]);
  });
});

describe("orderMyProjects", () => {
  const project = (id: string, name: string) => ({ id, name });
  it("puts recently viewed first, then the rest by name", () => {
    const all = [project("1", "Zeta"), project("2", "alpha"), project("3", "Beta")];
    expect(orderMyProjects(all, ["3", "1"]).map((p) => p.id)).toEqual(["3", "1", "2"]);
  });
  it("ignores recent projects that can't be browsed and repeated ones", () => {
    const all = [project("1", "A")];
    expect(orderMyProjects(all, ["9", "1", "1"]).map((p) => p.id)).toEqual(["1"]);
  });
  it("shows at most eight", () => {
    const all = Array.from({ length: 12 }, (_, index) => project(String(index), `P${String(index).padStart(2, "0")}`));
    expect(orderMyProjects(all, ["11"])).toHaveLength(HOME_PROJECTS);
    expect(orderMyProjects(all, ["11"])[0].id).toBe("11");
  });
});
