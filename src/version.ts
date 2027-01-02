import { readFileSync } from "node:fs";

// `src/` and `dist/` both sit next to package.json, so this path works under tsx and after a build.
const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

/** The running RepoPilot version, from package.json. */
export const VERSION = packageJson.version;
