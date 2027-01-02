import { describe, expect, it, vi } from "vitest";
import { codeBlock, fingerprint, recordErrorReport } from "../../src/intake/intake.js";
import type { Octokit } from "../../src/github/types.js";

describe("fingerprint", () => {
  it("groups errors that differ only in ids and numbers", () => {
    const stack = "TypeError: x\n    at render (webpack:///src/Cart.tsx:10:5)\n    at node_modules/react/index.js:1:1";
    const a = fingerprint({ name: "TypeError", message: "Cannot read 'id' of order 123", stack });
    const b = fingerprint({ name: "TypeError", message: "Cannot read 'sku' of order 987", stack: stack.replace("10:5", "11:9") });
    const c = fingerprint({ name: "TypeError", message: "Cannot read 'id' of order 123", stack: stack.replace("render", "submit") });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});


describe("codeBlock", () => {
  it("preserves ordinary Markdown code blocks", () => {
    const fence = "`".repeat(3);
    expect(codeBlock("ordinary error")).toBe(
      `${fence}\nordinary error\n${fence}`
    );
  });

  it.each([1, 2, 3, 4, 8])(
    "handles runs of %i backticks",
    (length) => {
      const content = `Error\n${"`".repeat(length)}\nDetails`;
      const fence = "`".repeat(Math.max(3, length + 1));

      expect(codeBlock(content)).toBe(
        `${fence}\n${content}\n${fence}`
      );
    }
  );

  it("uses the longest run of backticks", () => {
    const content = `${"`".repeat(3)}\n${"`".repeat(5)}\nDetails`;
    const fence = "`".repeat(6);

    expect(codeBlock(content)).toBe(
      `${fence}\n${content}\n${fence}`
    );
  });
});

describe("recordErrorReport Markdown", () => {
  it("keeps error messages and stack traces in separate code blocks", async () => {
    const create = vi.fn(async (_input: { body: string }) => ({
      data: {
        number: 1,
        html_url: "https://example.invalid/issues/1",
      },
    }));

    const octokit = {
      rest: {
        search: {
          issuesAndPullRequests: vi.fn(async () => ({
            data: { items: [] },
          })),
        },
        issues: {
          getLabel: vi.fn(async () => ({})),
          create,
        },
      },
    } as unknown as Octokit;

    const message = `Unexpected input\n${"`".repeat(3)}\n# Details`;
    const stack = `Stack trace\n${"`".repeat(4)}\n- More details`;

    await recordErrorReport(
      octokit,
      { owner: "acme", repo: "example" },
      { name: "Error", message, stack, count: 1 }
    );

    expect(create).toHaveBeenCalledTimes(1);

    const call = create.mock.calls[0];
    if (!call) throw new Error("Expected an issue creation call");
    const body = call[0].body;
    const errorFence = "`".repeat(4);
    const stackFence = "`".repeat(5);

    expect(body).toContain(
      `### Error\n${errorFence}\nError: ${message}\n${errorFence}`
    );

    expect(body).toContain(
      `### Stack trace\n${stackFence}\n${stack}\n${stackFence}`
    );

    expect(body).toContain("### First seen");
  });
});
