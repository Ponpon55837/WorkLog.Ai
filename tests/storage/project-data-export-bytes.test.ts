import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_PROJECT_DATA_VALUE_LENGTH,
  PROJECT_DATA_CARRIED_TABLES,
  PROJECT_DATA_EXPORT_COLUMNS,
  PROJECT_DATA_FORMAT_VERSION,
} from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { seedProjectDataWorld, type SeededProjectDataWorld } from "./project-data-world.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const directories: string[] = [];
const worlds: SeededProjectDataWorld[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const { store } of worlds.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** Two projects with a row in every table, none of which holds anything an export masks. */
function world(): { directory: string } & SeededProjectDataWorld {
  const directory = makeTemporaryDirectory("wi-export-bytes-");
  directories.push(directory);
  const seeded = seedProjectDataWorld(directory);
  worlds.push(seeded);
  return { directory, ...seeded };
}

/** The file these rows make by the format alone, written without a line of the export's own code. */
function plainFile(db: DatabaseSync, exportedAt: string): string {
  const collator = new Intl.Collator();
  const tables = PROJECT_DATA_CARRIED_TABLES.map((table) => {
    const rows = db.prepare(`SELECT ${PROJECT_DATA_EXPORT_COLUMNS[table].join(", ")} FROM ${table}`).all();
    const key = ({ created_at: at, id }: (typeof rows)[number]) =>
      table === "outstanding_item_events" ? [String(at), String(id)] : [String(id)];
    rows.sort((left, right) => {
      const rights = key(right);
      return key(left).reduce((order, part, index) => order || collator.compare(part, rights[index]!), 0);
    });
    return [table, rows] as const;
  });
  const projectIds = db
    .prepare("SELECT id FROM projects")
    .all()
    .map(({ id }) => String(id))
    .sort();
  return JSON.stringify({
    format: "work-intelligence-export",
    formatVersion: PROJECT_DATA_FORMAT_VERSION,
    schemaVersion: LATEST_SCHEMA_VERSION,
    exportedAt,
    scope: { projectIds },
    tables: Object.fromEntries(tables),
  });
}

describe("an export under every limit (#735)", () => {
  it.each([
    ["as seeded", undefined],
    ["with one value of exactly the limit", MAX_PROJECT_DATA_VALUE_LENGTH],
  ])("holds the stored rows and nothing of the check, byte for byte: %s", (_name, length) => {
    const { directory, store, projectIds } = world();
    const db = store.databaseHandle;
    if (length !== undefined) db.prepare("UPDATE sessions SET summary = ?").run("w".repeat(length));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-02T03:04:05.000Z"));
    const plain = plainFile(db, "2030-01-02T03:04:05.000Z");
    const target = join(directory, "export.json");
    const { bytes } = store.writeProjectDataExport({ projectIds }, target);
    const written = readFileSync(target);
    expect(written.byteLength).toBe(bytes);
    expect(written.equals(Buffer.from(plain))).toBe(true);
    expect(JSON.stringify(store.exportProjectData({ projectIds })) === plain).toBe(true);
  });
});
