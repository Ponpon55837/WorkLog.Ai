// isMainModule is `import.meta.main` and nothing else; what it adds is the refusal on a Node that has no such property.
// Without it an unbundled script would read "undefined" as "imported", do nothing and exit 0 (RT4-H1, RT5-L5).
import { describe, expect, it } from "vitest";
import { isMainModule } from "../../scripts/main-module.mjs";

describe("isMainModule", () => {
  it("is what Node says: true when started from the command line, false when imported", () => {
    expect(isMainModule({ main: true } as ImportMeta)).toBe(true);
    expect(isMainModule({ main: false } as ImportMeta)).toBe(false);
  });

  it("throws on a Node before 24.2, where import.meta.main is not defined, instead of reading it as imported", () => {
    for (const meta of [{}, { main: undefined }, { main: "true" }, { main: 1 }] as unknown as ImportMeta[])
      expect(() => isMainModule(meta)).toThrow(/Node\.js 24\.2 or newer is required/);
  });
});
