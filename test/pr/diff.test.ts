import { describe, expect, it } from "vitest";
import { parsePatch } from "../../src/pr/diff.js";
import { PATCH } from "../support/fixtures.js";

describe("parsePatch", () => {
  it("maps added and context lines to new-side line numbers", () => {
    const { commentable, added } = parsePatch(PATCH);
    expect([...commentable]).toEqual([10, 11, 12, 13, 14, 15]);
    expect(added.map((a) => a.line)).toEqual([11, 12, 13]);
  });

  it("handles multiple hunks", () => {
    const { added } = parsePatch("@@ -1,1 +1,1 @@\n-a\n+b\n@@ -20,0 +20,2 @@\n+c\n+d");
    expect(added).toEqual([
      { line: 1, text: "b" },
      { line: 20, text: "c" },
      { line: 21, text: "d" },
    ]);
  });
});
