import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assertRealCopyAllowed,
  assertSchemaSupported,
  liveLocations,
} from "../../packages/storage/bench/equivalence/guards.mjs";
import { formatTable, formatTotals } from "../../packages/storage/bench/equivalence/printer.mjs";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const runScript = fileURLToPath(new URL("../../packages/storage/bench/equivalence/run.mjs", import.meta.url));

describe("real-copy mode refusals", () => {
  let directory = "";
  let copy = "";
  let locations: ReturnType<typeof liveLocations>;

  beforeEach(() => {
    directory = makeTemporaryDirectory("wi-real-copy-test-");
    copy = join(directory, "copy.sqlite");
    const db = new DatabaseSync(copy);
    db.exec("CREATE TABLE schema_migrations (version INTEGER); INSERT INTO schema_migrations VALUES (46), (48);");
    db.close();
    locations = liveLocations({ env: {}, home: join(directory, "home"), repositoryRoot: join(directory, "repo") });
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("accepts a quiet synthetic copy outside every live location", () => {
    expect(assertRealCopyAllowed(copy, locations)).toContain("copy.sqlite");
  });

  it("refuses a missing file and an option used as a path", () => {
    expect(() => assertRealCopyAllowed(join(directory, "missing.sqlite"), locations)).toThrow(/existing file/);
    expect(() => assertRealCopyAllowed("--reveal", locations)).toThrow(/file path/);
  });

  it("refuses the configured live database and the folders a live database can sit in", () => {
    const live = liveLocations({
      env: { WORK_INTELLIGENCE_DB: copy },
      home: join(directory, "home"),
      repositoryRoot: join(directory, "repo"),
    });
    expect(() => assertRealCopyAllowed(copy, live)).toThrow(/live database/);
    const inRepository = liveLocations({ env: {}, home: join(directory, "home"), repositoryRoot: directory });
    expect(() => assertRealCopyAllowed(copy, inRepository)).toThrow(/inside the repository/);
    const home = join(directory, "home", ".work-intelligence");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "data.sqlite"), "x");
    expect(() => assertRealCopyAllowed(join(home, "data.sqlite"), locations)).toThrow(
      /inside the repository or a live data folder/,
    );
  });

  it("resolves a symlinked parent of a live folder that does not exist yet", () => {
    // The folders are named through a link, as macOS names the temp directory (/var is a link to /private/var).
    const linked = join(directory, "linked");
    symlinkSync(directory, linked, "dir");
    const viaLink = liveLocations({ env: {}, home: join(linked, "home"), repositoryRoot: join(linked, "repo") });
    const home = join(directory, "home", ".work-intelligence");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "data.sqlite"), "x");
    expect(() => assertRealCopyAllowed(join(home, "data.sqlite"), viaLink)).toThrow(/live data folder/);
    const configured = liveLocations({
      env: { WORK_INTELLIGENCE_DB: join(linked, "copy.sqlite") },
      home: join(linked, "home"),
      repositoryRoot: join(linked, "repo"),
    });
    expect(() => assertRealCopyAllowed(copy, configured)).toThrow(/live database/);
  });

  it("refuses a file with a write-ahead log beside it", () => {
    writeFileSync(`${copy}-wal`, "x");
    expect(() => assertRealCopyAllowed(copy, locations)).toThrow(/write-ahead log/);
  });

  it("refuses a schema newer than the base build and reads the version of an older one", () => {
    expect(() => assertSchemaSupported(copy, 46)).toThrow(/newer schema/);
    expect(assertSchemaSupported(copy, 48)).toBe(48);
  });

  it("is refused by the command before any build is prepared, with no path in the message", () => {
    writeFileSync(`${copy}-wal`, "x");
    const refused = spawnSync(process.execPath, [runScript, "--real-copy", copy], { encoding: "utf8" });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("write-ahead log");
    expect(refused.stderr).not.toContain(directory);
    const revealed = spawnSync(process.execPath, [runScript, "--real-copy", copy, "--reveal", "x"], {
      encoding: "utf8",
    });
    expect(revealed.status).toBe(1);
    expect(revealed.stderr).toContain("--reveal is refused");
  });
});

describe("the command refuses a line that would compare nothing, before any build is prepared (RT7-L6)", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [runScript, ...args], { encoding: "utf8" });

  it("--tier= with no value exits 1", () => {
    const refused = run("--check", "--tier=");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("--tier= is empty");
  });

  it("--real-copy with no path exits 1 instead of running on synthetic data", () => {
    const refused = run("--check", "--real-copy");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("--real-copy needs a value");
  });
});

describe("real-copy printer", () => {
  it("prints registered case names and integers only", () => {
    const table = formatTable({ columns: ["base"], rows: [{ name: "a", cells: [3] }], allowedNames: ["a"] });
    expect(table).toContain("a");
    expect(() =>
      formatTable({ columns: ["base"], rows: [{ name: "secret", cells: [3] }], allowedNames: ["a"] }),
    ).toThrow();
    expect(() =>
      formatTable({ columns: ["base"], rows: [{ name: "a", cells: [1.5] }], allowedNames: ["a"] }),
    ).toThrow();
    expect(() => formatTotals({ projects: "x" as unknown as number })).toThrow();
  });
});
