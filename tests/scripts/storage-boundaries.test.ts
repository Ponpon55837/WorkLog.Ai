// The boundary check end to end (scripts/storage-boundaries/check.mjs) on a small storage source tree of its own, so
// that no change to the product can turn it red: the ledger is written from the tree, each planted violation turns the
// check red, and taking the plant out turns it green again. Needs `pnpm build` (the schema comes from it).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execBounded, spawnBounded } from "../helpers/bounded-process.js";
import { commands } from "../helpers/process-limit.js";

const script = fileURLToPath(new URL("../../scripts/storage-boundaries/check.mjs", import.meta.url));
const LEDGER = "scripts/storage-boundaries/ledger.txt";
const FILE = "packages/storage/src/knowledge-plant.ts";
const IMPORTED = 'import { OWN } from "./session-plant.js";';
const SOURCES = {
  [FILE]: `${IMPORTED}\nexport const READ = "SELECT title FROM sessions";\nexport const USED = OWN;\n`,
  "packages/storage/src/session-plant.ts": 'export const OWN = "SELECT summary FROM sessions";\n',
  "packages/storage/src/session-other.ts": 'export const OTHER = "SELECT id FROM sessions";\n',
};

let root = "";

const git = (...args: string[]) =>
  execBounded("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
const check = (...args: string[]) => spawnBounded(process.execPath, [script, "--root", root, ...args]);
/** Runs the check with `edit` applied to some files, puts them back, and returns the FAIL lines. */
function planted(edits: Record<string, (text: string) => string>) {
  const before = new Map(Object.keys(edits).map((path) => [path, readFileSync(join(root, path), "utf8")]));
  try {
    for (const [path, edit] of Object.entries(edits)) writeFileSync(join(root, path), edit(before.get(path)!));
    const run = check();
    expect(run.status).toBe(1);
    return run.stderr.trim().split("\n");
  } finally {
    for (const [path, text] of before) writeFileSync(join(root, path), text);
  }
}
const append = (line: string) => (text: string) => `${text}\n${line}\n`;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "wi-boundaries-plant-"));
  for (const [path, text] of Object.entries(SOURCES)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  mkdirSync(dirname(join(root, LEDGER)), { recursive: true });
  expect(check("--write").status).toBe(0);
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("storage boundary check", () => {
  it("writes a ledger of the violations and passes on it", () => {
    expect(readFileSync(join(root, LEDGER), "utf8").split("\n").slice(1, -1)).toEqual([
      "import knowledge-plant.ts -> session-plant.ts",
      "sql knowledge-plant.ts read sessions.title",
    ]);
    const run = check();
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  const newImport = append('import "./session-other.js";');
  const key = "import knowledge-plant.ts -> session-other.ts";

  it("is red on a new import across domains", commands(2), () => {
    expect(planted({ [FILE]: newImport })).toEqual([`FAIL new ${key}`]);
    expect(check().status).toBe(0);
  });

  it("is red when the new import is written into the ledger", commands(2), () => {
    expect(planted({ [FILE]: newImport, [LEDGER]: append(key) })).toEqual([`FAIL grown ${key}`]);
    expect(check().status).toBe(0);
  });

  it("is red when a listed import is gone and its entry stays", commands(2), () => {
    expect(planted({ [FILE]: (text) => text.replace(IMPORTED, "const OWN = '';") })).toEqual([
      "FAIL stale import knowledge-plant.ts -> session-plant.ts",
    ]);
    expect(check().status).toBe(0);
  });

  it("is red on a content column of a table the file already reads", commands(2), () => {
    const read = 'export const PLANT = "SELECT summary FROM sessions";';
    expect(planted({ [FILE]: append(read) })).toEqual(["FAIL new sql knowledge-plant.ts read sessions.summary"]);
    expect(check().status).toBe(0);
  });

  it("is red on a table name it cannot follow", commands(2), () => {
    const read = "export const plant = (anyTable: string) => `SELECT id FROM ${anyTable}`;";
    expect(planted({ [FILE]: append(read) })).toEqual(["FAIL new dynamic knowledge-plant.ts anyTable"]);
    expect(check().status).toBe(0);
  });

  it("refuses the forms that would hide a table name", commands(2), () => {
    const forms = [
      'export const A = "SELECT id FROM \\"sessions\\"";',
      'export const B = "SELECT s.id FROM sessions s, knowledge k";',
      'export const C = "SELECT id FROM " + "sessions";',
    ];
    const lines = planted({ [FILE]: append(forms.join("\n")) }).filter((line) => line.includes("table position"));
    expect(lines).toHaveLength(forms.length);
    expect(check().status).toBe(0);
  });
});
