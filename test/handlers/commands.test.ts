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
  });

  it("does not mistake filenames for commands", () => {
    expect(parseCommand("/repopilot.yml")).toBeNull();
    expect(parseCommand("/repopilot-qa.yml")).toBeNull();
    expect(parseCommand("Please check /repopilot.yml")).toBeNull();
  });

  it("accepts commands followed by whitespace or end of line", () => {
    expect(parseCommand("/repopilot")).toEqual({ name: "help" });
    expect(parseCommand("/repopilot help")).toEqual({ name: "help" });
    expect(parseCommand("/RepoPilot QA full")).toEqual({ name: "qa", mode: "full" });
    expect(parseCommand("  /repopilot analyze")).toEqual({ name: "analyze" });
  });

  it("accepts commands with tabs and trailing whitespace", () => {
    expect(parseCommand("/repopilot\tqa")).toEqual({ name: "qa" });
    expect(parseCommand("/repopilot help   ")).toEqual({ name: "help" });
  });
});
