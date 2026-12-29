import { describe, expect, it } from "vitest";
import { parseCommand } from "../../src/handlers/commands.js";

describe("parseCommand", () => {
  it("parses commands and arguments", () => {
    expect(parseCommand("/repopilot qa full")).toEqual({ name: "qa", mode: "full" });
    expect(parseCommand("/repopilot qa")).toEqual({ name: "qa" });
    expect(parseCommand("Thanks!\n/repopilot assign @octo-cat")).toEqual({ name: "assign", login: "octo-cat" });
    expect(parseCommand("/repopilot")).toEqual({ name: "help" });
    expect(parseCommand("/repopilot triage")).toEqual({ name: "analyze" });
  });

  it("rejects malformed input and ignores ordinary comments", () => {
    expect(parseCommand("/repopilot qa sometimes")).toEqual({ name: "unknown", raw: "/repopilot qa sometimes" });
    expect(parseCommand("/repopilot assign")).toMatchObject({ name: "unknown" });
    expect(parseCommand("/repopilot deploy")).toMatchObject({ name: "unknown" });
    expect(parseCommand("looks good to me")).toBeNull();
    expect(parseCommand("I ran /repopilot qa yesterday")).toBeNull();
    expect(parseCommand("> /repopilot qa")).toBeNull();
  });

  it.each([
    ["a backtick fence", "Try:\n```\n/repopilot qa full\n```"],
    ["a fence with a language", "```text\n/repopilot qa full\n```"],
    ["a tilde fence", "~~~\n/repopilot qa full\n~~~"],
    ["a fence that is never closed", "```\n/repopilot qa full"],
    ["a fence holding another kind of fence", "~~~\n```\n/repopilot qa full\n~~~"],
    ["a long fence holding a shorter one", "````\n```\n/repopilot qa full\n```\n/repopilot qa full\n````"],
    ["CRLF line endings", "```\r\n/repopilot qa full\r\n```\r\n"],
    ["indentation by four spaces", "Try:\n\n    /repopilot qa full"],
    ["indentation by a tab", "Try:\n\n\t/repopilot qa full"],
  ])("ignores a command in %s", (_name, body) => {
    expect(parseCommand(body)).toBeNull();
  });

  it("runs a real command before or after a code block", () => {
    const code = "```\n/repopilot qa full\n```";
    expect(parseCommand(`/repopilot review\n${code}`)).toEqual({ name: "review" });
    expect(parseCommand(`${code}\n/repopilot review`)).toEqual({ name: "review" });
    expect(parseCommand("```inline```\n   /repopilot review")).toEqual({ name: "review" });
  });
});
