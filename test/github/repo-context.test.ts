import { describe, expect, it } from "vitest";
import { rankPaths } from "../../src/github/repo-context.js";
import { BUG } from "../support/fixtures.js";

describe("rankPaths", () => {
  const paths = ["src/components/CheckoutForm.tsx", "src/components/CheckoutForm.test.tsx", "src/cart/cart.ts", "src/auth/login.ts", "docs/checkout.md"];

  it("puts quoted file names first and drops unrelated files", () => {
    const ranked = rankPaths(paths, `${BUG.title}\n${BUG.body}`, ["CheckoutForm.tsx"]);
    expect(ranked[0]).toBe("src/components/CheckoutForm.tsx");
    expect(ranked).toContain("src/cart/cart.ts");
    expect(ranked).not.toContain("src/auth/login.ts");
  });

  it("ranks tests below their source file", () => {
    const ranked = rankPaths(paths, BUG.body, ["CheckoutForm.tsx"]);
    expect(ranked.indexOf("src/components/CheckoutForm.tsx")).toBeLessThan(ranked.indexOf("src/components/CheckoutForm.test.tsx"));
  });
});
