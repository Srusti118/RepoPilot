import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { generateSchema, validateTemplate, validateValue } from "../scripts/schema.js";

describe("configuration JSON Schema", () => {
  it("matches the committed schema", async () => {
    const committed = await readFile(new URL("../schema/repopilot.schema.json", import.meta.url), "utf8");
    expect(generateSchema()).toBe(committed);
  });

  it("validates the YAML configuration template", async () => {
    await expect(validateTemplate(generateSchema())).resolves.toBeUndefined();
  });

  it("accepts an empty configuration and rejects unknown option names", () => {
    const schema = generateSchema();
    expect(() => validateValue(schema, {})).not.toThrow();
    expect(() => validateValue(schema, { triag: {} })).toThrow(/additional properties/i);
  });
});
