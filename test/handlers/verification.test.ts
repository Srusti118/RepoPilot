import { describe, expect, it } from "vitest";
import { isListedEnvironment } from "../../src/handlers/verification.js";

describe("isListedEnvironment", () => {
  const listed = ["staging", "production"];

  it.each(["production", "Production", "PRODUCTION", " Staging "])("matches %j", (name) => {
    expect(isListedEnvironment(name, listed)).toBe(true);
  });

  it("ignores case and spaces in the configured names too", () => {
    expect(isListedEnvironment("production", [" Production "])).toBe(true);
  });

  it.each(["Preview", "production-eu", ""])("does not match %j", (name) => {
    expect(isListedEnvironment(name, listed)).toBe(false);
  });
});
