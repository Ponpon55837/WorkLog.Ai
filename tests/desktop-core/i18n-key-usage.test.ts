import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pathsUnder } from "../helpers/listed-files.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SHELL = path.join(ROOT, "packages/desktop-core/src/shell");
const PRODUCT_DIRECTORIES = ["packages/desktop-core/src", "apps/desktop/src"];

function productFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) return name === "node_modules" || name === "dist" ? [] : productFiles(full);
    return full.endsWith(".ts") && !full.endsWith(".d.ts") ? [full] : [];
  });
}

/** Source without comments, so a key that is only mentioned in a doc comment still counts as unused. */
function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

const i18nFiles = pathsUnder(SHELL)
  .filter((name) => name.endsWith("-i18n.ts") || path.basename(name) === "i18n.ts")
  .map((name) => path.join(SHELL, name));

const productSources = PRODUCT_DIRECTORIES.flatMap((directory) => productFiles(path.join(ROOT, directory)));
const usage = productSources
  .filter((file) => !i18nFiles.includes(file))
  .map(code)
  .join("\n");
const helperUsage = i18nFiles.map(code).join("\n");

function declaredKeys(file: string): string[] {
  const keys = new Set<string>();
  for (const block of readFileSync(file, "utf8").matchAll(/export interface \w+ \{([\s\S]*?)\n\}/g)) {
    for (const member of (block[1] as string).matchAll(/^\s+readonly (\w+)\??:/gm)) keys.add(member[1] as string);
  }
  return [...keys];
}

describe("desktop-core i18n keys are used", () => {
  it("finds the i18n files", () => {
    expect(i18nFiles.length).toBeGreaterThanOrEqual(8);
  });

  for (const file of i18nFiles) {
    for (const key of declaredKeys(file)) {
      it(`${path.basename(file)}: ${key}`, () => {
        const access = new RegExp(`\\.${key}\\b|\\[\\s*["'\`]${key}["'\`]`);
        const destructured = new RegExp(`[{,]\\s*${key}\\s*[,}:]`);
        expect(access.test(helperUsage) || access.test(usage) || destructured.test(usage)).toBe(true);
      });
    }
  }
});
