import { describe, expect, it } from "vitest";
import { fingerprint } from "../../src/intake/intake.js";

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
