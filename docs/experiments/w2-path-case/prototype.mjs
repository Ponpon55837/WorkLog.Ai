// The product's reader as built (`pnpm build` first) with lines replaced: the design is `DESIGN`, a mutant is more
// replacements after it. Every line replaced must occur exactly once, so a changed product fails here and not silently.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL, URL } from "node:url";

const packages = new URL("../../../packages/", import.meta.url);
export const dist = (path) => import(new URL(`storage/dist/${path}`, packages).href);

const SERVICE = "file-history-service.js";
const PATHS = "file-history-paths.js";
const scratch = mkdtempSync(join(tmpdir(), "w2-path-case-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
let serial = 0;

/** [file, text as it is, text instead] */
export const DESIGN = [
  [SERVICE, 'import { COMPLETE, KEYSET_CURSOR_SHAPES,', 'import { pathKey, COMPLETE, KEYSET_CURSOR_SHAPES,'],
  [
    SERVICE,
    'const spellings = chosen && mode === "key" ? this.spellingsOf(scope) : [];',
    "const spellings = chosen ? this.spellingsOf(projectId, mode, match) : [];",
  ],
  [SERVICE, "spellingsOf(path) {", 'spellingsOf(projectId, mode, match) {\n        const path = this.pathScope(projectId, "key", mode === "exact" ? pathKey(match) : match);'],
  [
    SERVICE,
    "return rows.length > 1 ? rows : [];",
    'const told = rows.length > 1 || (mode === "exact" && rows.some((row) => row.path !== match));\n        return told ? rows : [];',
  ],
];

/** The reader class with `edits` made, from modules of its own; everything they import is the product's. */
export async function readerWith(edits) {
  serial += 1;
  const names = { [SERVICE]: `service-${serial}.mjs`, [PATHS]: `paths-${serial}.mjs` };
  const texts = Object.fromEntries(
    Object.keys(names).map((name) => [name, readFileSync(new URL(`storage/dist/${name}`, packages), "utf8")]),
  );
  for (const [file, from, to] of edits) {
    if (texts[file].split(from).length !== 2) throw new Error(`Not exactly once in ${file}: ${from}`);
    texts[file] = texts[file].replace(from, () => to);
  }
  for (const [name, text] of Object.entries(texts)) {
    const placed = text
      .replace(/from "\.\/([^"]+)"/g, (_all, path) =>
        names[path]
          ? `from ${JSON.stringify(pathToFileURL(join(scratch, names[path])).href)}`
          : `from ${JSON.stringify(new URL(`storage/dist/${path}`, packages).href)}`,
      )
      .replace(/from "@work-intelligence\/([^"/]+)"/g, (_all, name_) => `from ${JSON.stringify(new URL(`${name_}/dist/index.js`, packages).href)}`);
    writeFileSync(join(scratch, names[name]), placed);
  }
  return (await import(pathToFileURL(join(scratch, names[SERVICE])).href)).FileHistoryService;
}

export { PATHS, SERVICE };
