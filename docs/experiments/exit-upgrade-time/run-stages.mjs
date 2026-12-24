import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { judgeStaged } from "./judge.mjs";
import { buildVmProbe } from "./stage-probe.mjs";

/*
 * node docs/experiments/exit-upgrade-time/run-stages.mjs [--tier=S] [--variant=T] [--runs=3] [--fixtures=<dir>]
 *   [--storage=<dist>] [--out=<json>] [--mistakes]
 *
 * Upgrades fresh cold copies of the synthetic schema 46 file (packages/storage/bench/upgrade-scale.bench.mjs builds it):
 * `runs` times plain, `runs` times staged, alternating. Prints the table of the staged run with the median total, checks
 * every staged run (judge.mjs), and with --mistakes runs the planted wrong probes, each of which must fail that check.
 * `--fixtures` keeps the files in <dir>/<tier>, so tiers S and M are built once.
 */
const here = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(here, "..", "..", "..");
const option = (name, fallback) =>
  process.argv.slice(2).find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const tier = option("tier", "S");
const variant = option("variant", "T");
const runs = Number(option("runs", "3"));
const storage = resolve(option("storage", join(root, "packages", "storage", "dist")));
const workspace = mkdtempSync(join(tmpdir(), "wi-upgrade-stages-"));
const fixtures = resolve(option("fixtures", workspace));

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
}

function fixture() {
  const directory = join(fixtures, tier);
  const file = join(directory, `variant-${variant}.sqlite`);
  if (existsSync(file)) return file;
  mkdirSync(directory, { recursive: true });
  const bench = join(root, "packages", "storage", "bench", "upgrade-scale.bench.mjs");
  const built = spawnSync(process.execPath, [bench, `--tier=${tier}`, "--fixture-only", `--workspace=${directory}`], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (built.status !== 0) throw new Error("The schema 46 file could not be built.");
  return file;
}

const dropCaches = () =>
  spawnSync("sh", ["-c", "sync; echo 3 > /proc/sys/vm/drop_caches"], { stdio: "ignore" }).status === 0;

const probe = buildVmProbe();
const source = fixture();
let coldCache = true;
function upgrade(mode, extra = []) {
  const directory = mkdtempSync(join(workspace, `${mode}-`));
  try {
    const db = join(directory, "upgrade.sqlite");
    copyFileSync(source, db);
    coldCache = dropCaches() && coldCache;
    const out = join(directory, "result.json");
    const child = spawnSync(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", join(here, "upgrade-child.mjs"), `--db=${db}`, `--storage=${storage}`, `--out=${out}`, `--mode=${mode}`, ...(probe ? [`--probe=${probe}`] : []), ...extra],
      { stdio: ["ignore", "inherit", "inherit"] },
    );
    if (child.status !== 0) throw new Error(`The ${mode} upgrade failed.`);
    return JSON.parse(readFileSync(out, "utf8"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

let failed = false;
try {
  const plain = [];
  const staged = [];
  for (let run = 0; run < runs; run += 1)
    for (const mode of run % 2 === 0 ? ["plain", "staged"] : ["staged", "plain"])
      (mode === "plain" ? plain : staged).push(upgrade(mode));
  const verdicts = staged.map(judgeStaged);
  const plainMs = median(plain.map((run) => run.totalMs));
  const chosen = staged.find((run) => run.totalMs === median(staged.map((entry) => entry.totalMs)));
  const environment = {
    node: process.version,
    sqlite: process.versions.sqlite,
    platform: `${process.platform} ${process.arch}`,
    cpu: `${cpus().length} x ${cpus()[0]?.model.trim()}`,
    memoryGiB: Math.round(totalmem() / 2 ** 30),
    coldCache,
  };
  const pages = (count) => `${((count * chosen.pageSize) / 2 ** 20).toFixed(1)} MiB`;
  console.log(`tier ${tier}, variant ${variant}, ${JSON.stringify(environment)}`);
  console.log(`file ${pages(chosen.pagesBefore)} -> ${pages(chosen.pagesAfter)}, ${chosen.migration57?.reindexedSessions} Sessions indexed again by migration 57`);
  console.log(`\n| segment | ms | % | JS ms | VM steps | pages written |\n| --- | ---: | ---: | ---: | ---: | ---: |`);
  for (const segment of chosen.staged.segments) {
    const vacuum = segment.name === "backup: VACUUM INTO";
    // The copy's pages go through the attached file's own cache, closed before the statement ends: the file's own size.
    const written = vacuum ? chosen.pagesBefore : segment.pagesWritten;
    console.log(
      `| ${segment.name} | ${segment.ms.toFixed(1)} | ${((100 * segment.ms) / chosen.totalMs).toFixed(1)} | ${segment.jsMs.toFixed(1)} | ${vacuum ? segment.ticks : segment.vmSteps} | ${written} |`,
    );
  }
  const total = chosen.staged.segments.reduce((sum, segment) => sum + segment.ms, 0);
  console.log(`| **sum** | ${total.toFixed(1)} | ${((100 * total) / chosen.totalMs).toFixed(1)} | | | |`);
  console.log(`\nplain ${plain.map((run) => run.totalMs.toFixed(0)).join(", ")} ms; staged ${staged.map((run) => run.totalMs.toFixed(0)).join(", ")} ms; staged median / plain median ${(chosen.totalMs / plainMs).toFixed(3)}`);
  console.log(`write lock held ${chosen.staged.lockHeldMs.toFixed(0)} ms`);
  verdicts.forEach((verdict, index) => {
    console.log(
      `staged run ${index + 1}: segments differ from the wall clock by ${(100 * verdict.sumOff).toFixed(3)} %, from applied_at by at most ${verdict.worstRecordMs.toFixed(1)} ms; ${verdict.steps} steps by counters, ${verdict.ticks} by progress handler: ${verdict.problems.length === 0 ? "ok" : `FAIL\n  ${verdict.problems.join("\n  ")}`}`,
    );
    failed ||= verdict.problems.length > 0;
  });
  if (process.argv.includes("--mistakes")) {
    for (const mistake of ["late-boundary", "lost-counter", "dropped-segment"]) {
      const run = upgrade("staged", [`--mistake=${mistake}`]);
      if (mistake === "dropped-segment")
        run.staged.segments = run.staged.segments.filter((segment) => segment.name !== "backup: VACUUM INTO");
      const { problems } = judgeStaged(run);
      console.log(`mistake ${mistake}: ${problems.length > 0 ? `red (${problems.length}): ${problems.slice(0, 2).join("; ")}` : "NOT CAUGHT"}`);
      failed ||= problems.length === 0;
    }
  }
  const out = option("out");
  if (out)
    writeFileSync(
      out,
      `${JSON.stringify(
        {
          tier,
          variant,
          environment,
          pageSize: chosen.pageSize,
          pagesBefore: chosen.pagesBefore,
          pagesAfter: chosen.pagesAfter,
          reindexedSessions: chosen.migration57?.reindexedSessions,
          plainMs: plain.map((run) => Math.round(run.totalMs)),
          stagedMs: staged.map((run) => Math.round(run.totalMs)),
          lockHeldMs: Math.round(chosen.staged.lockHeldMs),
          plainMigrationEndsMs: plain.map((run) => Object.fromEntries(run.record.map((entry) => [entry.version, entry.atMs]))),
          segments: chosen.staged.segments.map((segment) =>
            Object.fromEntries(Object.entries(segment).map(([key, value]) => [key, typeof value === "number" ? Math.round(value * 10) / 10 : value])),
          ),
          statements: chosen.staged.statements
            .filter((statement) => statement.ms >= chosen.totalMs / 1000)
            .sort((left, right) => right.ms - left.ms)
            .slice(0, 60)
            .map(({ sql, ms, ...rest }) => ({ ...rest, ms: Math.round(ms * 10) / 10, sql: sql.slice(0, 200) })),
        },
        null,
        2,
      )}\n`,
    );
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
