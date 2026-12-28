import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string): string => readFileSync(join(repositoryRoot, path), "utf8");
/** Release notes and the desktop design records describe the tree of their own time. */
const HISTORY = /^(docs\/releases\/1\.[0-7]\.|docs\/desktop\/|CHANGELOG\.md$)/;

describe("what went with the plugin and the .mcpb stays gone", () => {
  it("is built by no release or CI step", () => {
    for (const workflow of [".github/workflows/release.yml", ".github/workflows/ci.yml"]) {
      expect(read(workflow), workflow).not.toMatch(/build:plugin|dist\/plugin|\.mcpb/);
    }
  });

  it("is worded in no text the Web page or the App shows", () => {
    for (const catalog of [
      "apps/web/src/i18n/locales/zh-TW.json",
      "apps/web/src/i18n/locales/en-US.json",
      "packages/desktop-core/src/shell/setup-i18n.ts",
    ]) {
      // `plugin-link` is the name of the file a former checkout link left, which still picks a database.
      expect(read(catalog).replaceAll('"plugin-link":', ""), catalog).not.toMatch(/plugin|\bmcpb\b/i);
    }
  });

  it("is linked from no document, like any other file that is not there", () => {
    const documents = execFileSync("git", ["ls-files", "*.md"], { cwd: repositoryRoot, encoding: "utf8" })
      .split("\n")
      .filter((path) => path && !HISTORY.test(path));
    const broken = documents.flatMap((document) =>
      [...read(document).matchAll(/\]\(([^)\s]+)\)/g)]
        .map((match) => (match[1] as string).split("#")[0] as string)
        .filter((target) => target && !/^[a-z]+:/i.test(target))
        .filter((target) => !existsSync(join(repositoryRoot, dirname(document), target)))
        .map((target) => `${document} -> ${target}`),
    );
    expect(documents.length).toBeGreaterThan(20);
    expect(broken).toEqual([]);
  });
});
