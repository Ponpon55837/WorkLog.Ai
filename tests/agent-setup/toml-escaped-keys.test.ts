import { describe, expect, it } from "vitest";
import { scanTomlStatements } from "../../packages/agent-setup/src/toml.js";

/** Keys TOML allows and a JSON string parser does not read; `\/` is the other way round. */
describe("quoted keys of a Codex configuration", () => {
  it.each([
    [String.raw`"work\U0000002Dintelligence"`, "work-intelligence"],
    [String.raw`"\U0001F600"`, "😀"],
    [String.raw`"a\"b"`, 'a"b'],
    [String.raw`'C:\new'`, String.raw`C:\new`],
    [`""`, ""],
    [`"__proto__"`, "__proto__"],
  ])("reads %s", (token, key) => {
    expect(scanTomlStatements(`[mcp_servers.${token}]\n${token} = 1\n`)).toMatchObject([
      { path: ["mcp_servers", key] },
      { fullPath: ["mcp_servers", key, key] },
    ]);
  });

  it.each([String.raw`"a\/b"`, `"""a"""`, `'''a'''`, `"open`, `"a" b`])("refuses %s", (token) => {
    expect(scanTomlStatements(`${token} = 1\n`)).toBeUndefined();
  });
});
