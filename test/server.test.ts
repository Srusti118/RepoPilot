import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("server entry point", () => {
  it("starts listening", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    // A separate process, so the server's top-level code runs as it does under `npm run dev`.
    // Values set here win over a local .env file.
    const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: {
        PATH: process.env.PATH,
        APP_ID: "1",
        PRIVATE_KEY: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
        WEBHOOK_SECRET: "test",
        WEBHOOK_PROXY_URL: "",
        REPOPILOT_AI: "off",
        LOG_LEVEL: "info", // The default, "warn", hides the listening message.
        PORT: "0",
      },
    });

    let output = "";
    try {
      await new Promise<void>((resolve, reject) => {
        const read = (chunk: Buffer) => {
          output += chunk.toString();
          if (output.includes("RepoPilot listening")) resolve();
        };
        child.stdout.on("data", read);
        child.stderr.on("data", read);
        child.on("exit", () => reject(new Error(`Server exited early:\n${output}`)));
      });
    } finally {
      child.kill();
    }

    expect(output).toContain("RepoPilot listening");
  }, 30_000);
});
