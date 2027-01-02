import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { z } from "zod";
import { parseDocument } from "yaml";
import { RepoPilotConfigSchema } from "../src/config.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = resolve(root, "schema/repopilot.schema.json");
const templatePath = resolve(root, "templates/repopilot.yml");
const schemaUri = "https://json-schema.org/draft/2020-12/schema";

function closeNamedObjects(value: unknown): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return;

  const schema = value as Record<string, unknown>;
  if (schema.type === "object" && "properties" in schema) {
    schema.additionalProperties = false;
  }
  for (const child of Object.values(schema)) closeNamedObjects(child);
}

export function generateSchema(): string {
  const jsonSchema = z.toJSONSchema(RepoPilotConfigSchema, {
    io: "input",
    target: "draft-2020-12",
  });
  closeNamedObjects(jsonSchema);
  return `${JSON.stringify(
    {
      ...jsonSchema,
      $schema: schemaUri,
      title: "RepoPilot configuration",
      description: "Configuration for .github/repopilot.yml.",
    },
    null,
    2,
  )}\n`;
}

export function validateValue(schemaText: string, value: unknown): void {
  const schema = JSON.parse(schemaText) as object;
  const ajv = new Ajv2020({ allErrors: true });
  addFormats.default(ajv);
  const validate = ajv.compile(schema);
  if (!validate(value)) {
    throw new Error(ajv.errorsText(validate.errors, { separator: "\n" }));
  }
}

export async function validateTemplate(schemaText: string): Promise<void> {
  const templateText = await readFile(templatePath, "utf8");
  const document = parseDocument(templateText);
  if (document.errors.length > 0) {
    throw new Error(`Invalid YAML in templates/repopilot.yml: ${document.errors.map((error) => error.message).join("; ")}`);
  }
  try {
    validateValue(schemaText, document.toJS());
  } catch (error) {
    throw new Error(`templates/repopilot.yml does not match schema/repopilot.schema.json:\n${String(error)}`);
  }
}

async function main(): Promise<void> {
  const expected = generateSchema();
  const checkOnly = process.argv.includes("--check");

  if (checkOnly) {
    let actual: string;
    try {
      actual = await readFile(schemaPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error("schema/repopilot.schema.json is missing; run `npm run schema` to generate it.");
      }
      throw error;
    }

    if (actual !== expected) {
      throw new Error("schema/repopilot.schema.json is out of date; run `npm run schema` to regenerate it.");
    }
    validateValue(actual, {});
    await validateTemplate(actual);
    console.log("JSON Schema is up to date and templates/repopilot.yml is valid.");
    return;
  }

  await mkdir(dirname(schemaPath), { recursive: true });
  await writeFile(schemaPath, expected);
  validateValue(expected, {});
  await validateTemplate(expected);
  console.log("Generated schema/repopilot.schema.json and validated templates/repopilot.yml.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
