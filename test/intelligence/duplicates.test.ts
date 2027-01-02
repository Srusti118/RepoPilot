import { describe, expect, it, vi } from "vitest";
import { disabledAi, type AiProvider } from "../../src/ai/client.js";
import {
  buildDuplicateSearchQuery,
  detectDuplicates,
  rankDuplicateCandidates,
  scoreDuplicateCandidate,
  type DuplicateCandidate,
} from "../../src/intelligence/duplicates.js";

const newIssue = {
  title: "Checkout crashes when the cart is empty",
  body: "Empty cart and click pay. Error in `CheckoutForm.tsx`.",
  keywords: ["CheckoutForm.tsx", "items.reduce"],
};

describe("buildDuplicateSearchQuery", () => {
  it("scopes to open issues in the repository with informative terms", () => {
    const q = buildDuplicateSearchQuery("acme", "shop", newIssue.title, newIssue.keywords);
    expect(q).toContain("repo:acme/shop");
    expect(q).toContain("is:issue");
    expect(q).toContain("is:open");
    expect(q).toContain("CheckoutForm.tsx");
    expect(q.length).toBeLessThanOrEqual(256);
  });
});

describe("scoreDuplicateCandidate", () => {
  it("scores very similar issues high", () => {
    const similar: DuplicateCandidate = {
      number: 42,
      title: "Checkout crashes when cart is empty",
      body: "Stack trace points to `CheckoutForm.tsx` calling `items.reduce`.",
    };
    const unrelated: DuplicateCandidate = {
      number: 99,
      title: "Add dark mode toggle to settings page",
      body: "It would be nice to have a theme switcher in `SettingsPage.tsx`.",
    };
    expect(scoreDuplicateCandidate(newIssue, similar)).toBeGreaterThan(0.7);
    expect(scoreDuplicateCandidate(newIssue, unrelated)).toBeLessThan(0.2);
  });

  it("caps ranked results and skips candidates below the threshold", () => {
    const candidates: DuplicateCandidate[] = [
      { number: 1, title: "Checkout crashes when cart is empty", body: "In `CheckoutForm.tsx`" },
      { number: 2, title: "Empty cart checkout crashes", body: "Same `CheckoutForm.tsx` error" },
      { number: 3, title: "Checkout page crashes on empty cart", body: "`CheckoutForm.tsx` throws" },
      { number: 4, title: "Cart is empty causes checkout crash", body: "`CheckoutForm.tsx`" },
      { number: 5, title: "Unrelated README typo", body: "Fix spelling" },
    ];
    const ranked = rankDuplicateCandidates(newIssue, candidates);
    expect(ranked.some((r) => r.number === 5)).toBe(false);
    expect(ranked.length).toBeLessThanOrEqual(5);
    expect(ranked[0]?.score).toBeGreaterThanOrEqual(ranked[1]?.score ?? 0);
  });
});

describe("detectDuplicates", () => {
  const candidates: DuplicateCandidate[] = [
    { number: 10, title: "Checkout crashes when cart is empty", body: "In `CheckoutForm.tsx`" },
    { number: 11, title: "Empty cart checkout crashes", body: "In `CheckoutForm.tsx`" },
    { number: 12, title: "Checkout page crashes on empty cart", body: "In `CheckoutForm.tsx`" },
    { number: 13, title: "Cart empty checkout crash", body: "In `CheckoutForm.tsx`" },
  ];

  it("works with AI disabled and returns at most three matches", async () => {
    const matches = await detectDuplicates(disabledAi, newIssue, candidates);
    expect(matches.length).toBe(3);
    expect(matches.every((m) => [10, 11, 12, 13].includes(m.number))).toBe(true);
    expect(matches[0]?.reason).toBeTruthy();
  });

  it("confirms with AI, wraps candidates in fences, and drops hallucinated issue numbers", async () => {
    const structured = vi.fn(async (req: { prompt: string }) => {
      expect(req.prompt).toContain('<issue_candidate number="10">');
      expect(req.prompt).toContain("</issue_candidate>");
      return {
        duplicates: [
          { number: 999, reason: "Hallucinated issue not in candidates" },
          { number: 10, reason: "Same empty-cart crash in CheckoutForm.tsx" },
          { number: 10, reason: "Duplicate entry should be deduped" },
          { number: 11, reason: "Describes the identical pay click crash" },
        ],
      };
    });
    const fakeAi: AiProvider = {
      enabled: true,
      structured: structured as AiProvider["structured"],
    };

    const matches = await detectDuplicates(fakeAi, newIssue, candidates);
    expect(structured).toHaveBeenCalledTimes(1);
    expect(matches.map((m) => m.number)).toEqual([10, 11]);
    expect(matches[0]?.reason).toBe("Same empty-cart crash in CheckoutForm.tsx");
  });

  it("respects an empty AI confirmation without falling back to heuristics", async () => {
    const fakeAi: AiProvider = {
      enabled: true,
      structured: vi.fn(async () => ({ duplicates: [] })) as AiProvider["structured"],
    };
    expect(await detectDuplicates(fakeAi, newIssue, candidates)).toEqual([]);
  });

  it("falls back to heuristic scoring if the AI call returns null", async () => {
    const fakeAi: AiProvider = {
      enabled: true,
      structured: vi.fn(async () => null) as AiProvider["structured"],
    };
    const matches = await detectDuplicates(fakeAi, newIssue, candidates);
    expect(matches.length).toBe(3);
  });
});
