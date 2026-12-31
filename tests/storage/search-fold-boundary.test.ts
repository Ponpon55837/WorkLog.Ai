import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ownCaseSearches } from "../helpers/case-fold-scan.js";

/*
 * Every search folds upper and lower case in one place, `foldForSearch` (#659): a second fold anywhere finds what the
 * list beside it does not. In product source no function may look for a text in another by a fold of its own, but these.
 */
const ALLOWED: ReadonlyArray<{ file: string; functions: readonly string[]; why: string }> = [
  {
    file: "packages/storage/src/knowledge-page-search.ts",
    functions: ["possibleWords"],
    why: "sorts out pages before the words of its own index are compared, and leaves every word with a sigma to them",
  },
  {
    file: "packages/storage/src/search-text.ts",
    functions: ["excerptAround"],
    why: "places the excerpt of a hit around the words of that same index; it finds nothing",
  },
  {
    file: "packages/storage/src/search-repository.ts",
    functions: ["matchStoredPaths"],
    why: "repeats for a path what its pattern index holds, which folds ASCII only",
  },
  {
    file: "packages/storage/src/schema-migrations.ts",
    functions: ["replacedTriggers", "stampGuardsSql", "stampedTableSql", "updateStampsSql", "versionedTableSql"],
    why: "names of triggers and their operations",
  },
  {
    file: "packages/desktop-core/src/backend/ring-buffer.ts",
    functions: ["replaceAll"],
    why: "masks a secret in a log line",
  },
  {
    file: "packages/desktop-core/src/legacy-service/disable.ts",
    functions: ["matchesLegacyRunner"],
    why: "a Windows path in a command line",
  },
  {
    file: "packages/agent-setup/src/plan.ts",
    functions: ["launcherShimConflict"],
    why: "a file name in a list of names",
  },
  {
    file: "packages/shared/src/agent-observations.ts",
    functions: ["readHostObservations"],
    why: "an Agent's id in the list of known ones",
  },
  {
    file: "apps/desktop/src/main/update-session.ts",
    functions: ["updateSession"],
    why: "a header's name in a list of names",
  },
  {
    file: "apps/web/src/api/transport.ts",
    functions: ["isGatewayFailure"],
    why: "the content type of an answer",
  },
];

const root = fileURLToPath(new URL("../../", import.meta.url));

/** The scripts of a `.vue` file, its template left out: a search is computed in the script. */
const scriptOf = (file: string, text: string): string =>
  file.endsWith(".vue")
    ? [...text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(([, script]) => script).join("\n")
    : text;

function productSources(): Array<{ file: string; text: string }> {
  return ["packages", "apps"].flatMap((group) =>
    readdirSync(join(root, group)).flatMap((name) => {
      const directory = `${group}/${name}/src`;
      return readdirSync(join(root, group, name)).includes("src")
        ? readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })
            .filter((file) => /\.(?:[cm]?[jt]s|vue)$/.test(file))
            .map((file) => ({
              file: `${directory}/${file.split("\\").join("/")}`,
              text: scriptOf(file, readFileSync(join(root, directory, file), "utf8")),
            }))
        : [];
    }),
  );
}

describe("a search", () => {
  it("folds upper and lower case only by foldForSearch, but where a reason is given", () => {
    const found = productSources().flatMap(({ file, text }) =>
      ownCaseSearches(file, text).map((at) => `${file} ${at}`),
    );
    const allowed = ALLOWED.flatMap(({ file, functions }) => functions.map((name) => `${file} ${name} text`));
    expect(found.sort()).toEqual(allowed.sort());
  });

  it.each([
    ["a name", "const f = (a: string, b: string) => a.toLowerCase().includes(b);"],
    [
      "a variable",
      "function f(a: string, q: string) { const term = q.trim().toLowerCase(); return a.indexOf(term) >= 0; }",
    ],
    [
      "a helper",
      "const low = (v: string) => v.toLocaleLowerCase(); const f = (a: string, b: string) => low(a).includes(b);",
    ],
    [
      "a list",
      "function f(q: string, a: string) { for (const w of q.toLowerCase().split(' ')) if (a.includes(w)) return 1; }",
    ],
    ["an optional text", "const f = (a: string | undefined, b: string) => a?.toUpperCase().includes(b);"],
    ["a joined text", "const f = (a: string, b: string) => `${a.toLowerCase()} ${a}`.includes(b);"],
  ])("is refused with a fold of its own by %s", (_by, text) => {
    expect(ownCaseSearches("f.ts", text)).toEqual(["f text"]);
  });

  it.each([
    ["LOWER", "const f = (c: string) => `instr(LOWER(${c}), ?) > 0`;"],
    ["LIKE", "const f = () => \"SELECT 1 FROM t WHERE title LIKE '%' || ? || '%'\";"],
    ["LIKE of a value", "const f = (v: string) => `title LIKE ${v}`;"],
  ])("is refused with %s", (_by, text) => {
    expect(ownCaseSearches("f.ts", text)).toEqual(["f sql"]);
  });

  it("may use the shared fold, a list of answers and a pattern of the statement's own", () => {
    const text = `const f = (a: string, b: string) => foldForSearch(a).includes(foldForSearch(b));
      const yes = (a: string) => ["y", "yes"].includes(a.toLowerCase());
      const sql = "SELECT 1 FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'";`;
    expect(ownCaseSearches("f.ts", text)).toEqual([]);
  });
});
