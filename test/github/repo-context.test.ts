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

  it.each([
    ["PascalCase", "src/CartSummary.tsx", "the cart summary is empty"],
    ["camelCase", "src/cartSummary.ts", "the cart summary is empty"],
    ["an acronym", "src/parseHTTPResponse.ts", "the http response is cut off"],
    ["a directory", "src/OrderHistory/index.ts", "the order history is blank"],
  ])("matches words inside %s names", (_, path, text) => {
    expect(rankPaths([path, "src/auth/login.ts"], text, [])).toEqual([path]);
  });

  it("counts a repeated word once", () => {
    // Equal scores fall back to the shorter path.
    expect(rankPaths(["src/CartCart.ts", "src/cart.ts"], "cart", [])).toEqual(["src/cart.ts", "src/CartCart.ts"]);
  });

  it("keeps a path quoted in the issue first", () => {
    const text = "The cart summary is empty, see src/lib/totals.ts";
    expect(rankPaths(["src/CartSummary.tsx", "src/lib/totals.ts"], text, [])[0]).toBe("src/lib/totals.ts");
  });
});
