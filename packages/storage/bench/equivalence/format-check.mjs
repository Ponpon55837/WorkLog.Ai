import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMainModule } from "../../../../scripts/main-module.mjs";

const here = fileURLToPath(import.meta.url);

function fileDigest(path) {
  const hash = createHash("sha256").update(readFileSync(path));
  for (const suffix of ["-wal", "-journal"]) {
    if (existsSync(`${path}${suffix}`)) hash.update(suffix).update(readFileSync(`${path}${suffix}`));
  }
  return hash.digest("hex");
}

function runStep(step, values) {
  const result = spawnSync(
    process.execPath,
    [here, `--step=${step}`, ...Object.entries(values).map(([key, value]) => `--${key}=${value}`)],
    {
      encoding: "utf8",
      env: { ...process.env, NODE_OPTIONS: "--disable-warning=ExperimentalWarning" },
    },
  );
  if (result.status !== 0) throw new Error(`The format check step ${step} failed: ${result.stderr.trim()}`);
  return result.stdout.trim() ? JSON.parse(result.stdout) : undefined;
}

/** Exports a file with the branch build, then imports it into a fresh base-build database: it must be refused and leave the file byte-identical. */
export function checkBaseRefusesBranchExport({ baseRoot, branchRoot }) {
  const workspace = mkdtempSync(join(tmpdir(), "wi-format-check-"));
  try {
    const projectRoot = join(workspace, "project");
    mkdirSync(projectRoot);
    const bundlePath = join(workspace, "bundle.json");
    const exported = runStep("export", {
      build: branchRoot,
      db: join(workspace, "branch.sqlite"),
      root: projectRoot,
      out: bundlePath,
    });
    const basePath = join(workspace, "base.sqlite");
    runStep("create", { build: baseRoot, db: basePath });
    const before = fileDigest(basePath);
    const imported = runStep("import", { build: baseRoot, db: basePath, bundle: bundlePath });
    return {
      formatVersion: exported.formatVersion,
      refused: imported.refused ? 1 : 0,
      unchanged: fileDigest(basePath) === before ? 1 : 0,
    };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

async function step() {
  const option = (name) =>
    process.argv
      .slice(2)
      .find((argument) => argument.startsWith(`--${name}=`))
      ?.slice(name.length + 3) ?? "";
  const { WorkIntelligenceStore } = await import(
    pathToFileURL(join(option("build"), "packages", "storage", "dist", "index.js")).href
  );
  const store = new WorkIntelligenceStore(option("db"));
  try {
    if (option("step") === "export") {
      const project = store.addProject("Format check", option("root"));
      store.updateProject(project.id, { status: "tracked" });
      store.finalizeSession({
        projectRoot: option("root"),
        idempotencyKey: "format-check",
        title: "Format check",
        summary: "Format check Session.",
        completedAt: "2026-01-01T00:00:00.000Z",
      });
      // A build of 1.7 reads `type`, a later one the list of projects.
      const bundle = store.exportProjectData({ type: "all", projectIds: [project.id] });
      writeFileSync(option("out"), JSON.stringify(bundle));
      process.stdout.write(JSON.stringify({ formatVersion: bundle.formatVersion }));
    } else if (option("step") === "import") {
      let refused = false;
      try {
        store.importProjectData({ bundle: JSON.parse(readFileSync(option("bundle"), "utf8")) });
      } catch (error) {
        refused = typeof error === "object" && error !== null && "code" in error && error.code === "invalid_input";
      }
      process.stdout.write(JSON.stringify({ refused }));
    }
  } finally {
    store.close();
  }
}

if (isMainModule(import.meta)) await step();
