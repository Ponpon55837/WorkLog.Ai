// The boundary check end to end (scripts/storage-boundaries/check.mjs) on a copy of the real storage sources: each
// planted violation turns it red, and taking the plant out turns it green again. Needs `pnpm build` (the schema).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execBounded, spawnBounded } from "../helpers/bounded-process.js";
import { commands } from "../helpers/process-limit.js";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const SOURCE = "packages/storage/src";
const LEDGER = "scripts/storage-boundaries/ledger.txt";
// knowledge-breadth.ts is a knowledge file that already has entries: an import, and two columns of `sessions`.
const FILE = `${SOURCE}/knowledge-breadth.ts`;
const IMPORTED = 'import { CHANGED_FILES_NORMAL } from "./search-repository.js";';

let root = "";

const git = (...args: string[]) =>
  execBounded("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
const check = () =>
  spawnBounded(process.execPath, [join(repository, "scripts/storage-boundaries/check.mjs"), "--root", root]);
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
  cpSync(join(repository, SOURCE), join(root, SOURCE), { recursive: true });
  cpSync(join(repository, LEDGER), join(root, LEDGER), { recursive: true });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("storage boundary check", () => {
  it("passes on the sources the ledger was written from", () => {
    const run = check();
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  const newImport = append('import "./session-repository.js";');
  const key = "import knowledge-breadth.ts -> session-repository.ts";

  it("is red on a new import across domains", commands(2), () => {
    expect(planted({ [FILE]: newImport })).toEqual([`FAIL new ${key}`]);
    expect(check().status).toBe(0);
  });

  it("is red when the new import is written into the ledger", commands(2), () => {
    expect(planted({ [FILE]: newImport, [LEDGER]: append(key) })).toEqual([`FAIL grown ${key}`]);
    expect(check().status).toBe(0);
  });

  it("is red when a listed import is gone and its entry stays", commands(2), () => {
    const lines = planted({ [FILE]: (text) => text.replace(IMPORTED, "const CHANGED_FILES_NORMAL = '';") });
    expect(lines).toContain("FAIL stale import knowledge-breadth.ts -> search-repository.ts");
    expect(check().status).toBe(0);
  });

  it("is red on one more content column of a table the file already reads", commands(2), () => {
    const read = 'export const PLANT = "SELECT summary FROM sessions";';
    expect(planted({ [FILE]: append(read) })).toEqual(["FAIL new sql knowledge-breadth.ts read sessions.summary"]);
    expect(check().status).toBe(0);
  });

  it("is red on a table name it cannot follow", commands(2), () => {
    const read = "export const plant = (anyTable: string) => `SELECT id FROM ${anyTable}`;";
    expect(planted({ [FILE]: append(read) })).toEqual(["FAIL new dynamic knowledge-breadth.ts anyTable"]);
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
