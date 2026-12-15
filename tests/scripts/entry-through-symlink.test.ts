// RT4-H1: an entry point that decides "I was started from the command line" by comparing two spellings of a path is
// false behind a symlink (os.tmpdir() is /var/folders on macOS, and /var is a link), and then does nothing and exits 0.
// Each command here is started by a path that goes through a symlinked directory, and must still run. A command that
// ran nothing prints nothing and exits 0, so each assertion is about what only a run can produce.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { spawnBounded } from "../helpers/bounded-process.js";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A directory that is a symlink to `target` ("junction" is what a Windows runner may create without privileges). */
function linkTo(target: string): string {
  const parent = mkdtempSync(join(tmpdir(), "wi-entry-link-"));
  directories.push(parent);
  const link = join(parent, "link");
  symlinkSync(target, link, "junction");
  return link;
}

describe("a command started through a symlinked directory", () => {
  const through = (link: string, file: string, ...args: string[]) =>
    spawnBounded(process.execPath, [join(link, file), ...args], { cwd: tmpdir() });

  it("runs an unbundled script (import.meta.main)", () => {
    const run = through(linkTo(repository), "scripts/check-sqlite-version.mjs");
    expect(run.stdout).toMatch(/^Node\.js \S+ bundles SQLite /);
  });

  it("runs the entries of apps/server that are built to dist (isEntry)", () => {
    const link = linkTo(repository);
    const service = through(link, "apps/server/dist/service-cli.js");
    expect(service.status).toBe(2);
    expect(service.stderr).toContain("pnpm service:status");
    expect(through(link, "apps/server/dist/cli.js").stdout).toContain("pnpm db:maintain");
  });

  it("runs the entry of apps/mcp that is built to dist (isEntry)", () => {
    const run = through(linkTo(repository), "apps/mcp/dist/eval-recall.js");
    expect(run.status).toBe(1);
    expect(run.stderr + run.stdout).toContain("pnpm eval:recall");
  });
});

describe("isEntry", () => {
  const probe = (stem: string) => `import { isEntry } from ${JSON.stringify(
    pathToFileURL(join(repository, "packages/shared/dist/entry-module.js")).href,
  )};
console.log(JSON.stringify(isEntry(import.meta.url, ${JSON.stringify(stem)})));
`;

  function layout() {
    const real = mkdtempSync(join(tmpdir(), "wi-entry-real-"));
    directories.push(real);
    mkdirSync(join(real, "inner"));
    writeFileSync(join(real, "inner", "probe.mjs"), probe("probe"));
    writeFileSync(join(real, "inner", "other.mjs"), probe("other"));
    writeFileSync(join(real, "importer.mjs"), `await import("./inner/probe.mjs");\n`);
    return real;
  }
  const answer = (path: string) => spawnBounded(process.execPath, [path]).stdout.trim();

  it("is true when the module is the one started, by its real path or through a symlinked directory", () => {
    const real = layout();
    expect(answer(join(real, "inner/probe.mjs"))).toBe("true");
    expect(answer(join(linkTo(real), "inner/probe.mjs"))).toBe("true");
  });

  it("is false when the module was imported, and when another module shares its URL but not its name", () => {
    const real = layout();
    expect(answer(join(real, "importer.mjs"))).toBe("false");
    expect(answer(join(real, "inner/other.mjs"))).toBe("true");
    writeFileSync(join(real, "inner", "wrong.mjs"), probe("probe"));
    expect(answer(join(real, "inner/wrong.mjs"))).toBe("false");
  });
});
