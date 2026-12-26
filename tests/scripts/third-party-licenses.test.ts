import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { collectPackages, packageDirectoryOf, renderNotices } from "../../scripts/third-party-licenses.mjs";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

/** The `name version` rows of the committed list. */
const listed = [...read("THIRD_PARTY_LICENSES.txt").matchAll(/^(\S+) (\S+) \| [^|]+ \| [^|]+$/gm)].map(
  ([, name, version]) => ({ name, version }),
);

describe("third-party license list", () => {
  // Needs no build, so a dependency change is red here even before the full `--check`.
  it("names only versions the lockfile has", () => {
    const lockfile = read("pnpm-lock.yaml");
    const missing = listed.filter(
      ({ name, version }) =>
        !lockfile.includes(`\n  ${name}@${version}:`) && !lockfile.includes(`\n  '${name}@${version}':`),
    );
    expect(listed.length).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });

  it("finds the package of a bundled file, scoped or not, and skips the repository's sources", () => {
    expect(packageDirectoryOf("/r/node_modules/.pnpm/a@1/node_modules/a/dist/x.js")).toBe(
      "/r/node_modules/.pnpm/a@1/node_modules/a",
    );
    expect(packageDirectoryOf("C:\\r\\node_modules\\@s\\b\\x.js")).toBe("C:/r/node_modules/@s/b");
    expect(packageDirectoryOf("/r/packages/core/src/index.ts")).toBeUndefined();
  });

  it("renders the same text whatever order the bundlers report their inputs in", () => {
    const describePackage = (directory: string) => ({
      name: directory.slice(directory.lastIndexOf("/") + 1),
      version: "1.0.0",
      license: "MIT",
      text: "text",
    });
    const render = (parts: Record<string, string[]>) => renderNotices(collectPackages(parts, describePackage));
    expect(render({ Web: ["/node_modules/b/x", "/node_modules/a/x"], MCP: ["/node_modules/a/y"] })).toBe(
      render({ MCP: ["/node_modules/a/y"], Web: ["/node_modules/a/x", "/node_modules/b/x"] }),
    );
  });
});
