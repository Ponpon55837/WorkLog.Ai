// Time to plan with many hooks of the user's own in one event, for the package in SETUP_OWNER_PACKAGE.
// node docs/experiments/w2-setup-owner/cost.mjs <package folder>...   (packages must be built: dist/index.js)
import { Buffer } from "node:buffer";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { URL } from "node:url";

const seen = { reads: 0, bytes: 0 };
const readFileSync = fs.readFileSync;
fs.readFileSync = (...args) => {
  const value = readFileSync(...args);
  seen.reads += 1;
  seen.bytes += Buffer.byteLength(value);
  return value;
};
syncBuiltinESMExports();

const median = (values) => values.sort((left, right) => left - right)[Math.floor(values.length / 2)];
const EVENTS = ["Stop", "PreCompact", "SessionStart", "PreToolUse"];

console.log("package\tcase\thooks\tkB\treads\tbytes\tmedian ms\tconflicts\tactions");
for (const folder of process.argv.slice(2)) {
  const setup = await import(new URL(`../../../packages/${folder}/dist/index.js`, import.meta.url));
  for (const count of [10, 1_000, 20_000]) {
    for (const kind of ["fresh", "adopted-move"]) {
      const root = fs.mkdtempSync(join(tmpdir(), "setup-cost-"));
      try {
        const checkout = join(root, "checkout");
        const dist = join(checkout, "apps/mcp/dist");
        const skill = join(checkout, ".agents/skills/work-intelligence/SKILL.md");
        fs.mkdirSync(dist, { recursive: true });
        fs.mkdirSync(join(skill, ".."), { recursive: true });
        fs.writeFileSync(skill, "# fixture\n");
        for (const name of ["index.js", "launcher.js", "finalize-reminder.js", "codex-finalize-reminder.js"])
          fs.writeFileSync(join(dist, name), "//\n");
        const settings = join(root, ".claude/settings.json");
        fs.mkdirSync(join(root, ".claude"));
        const mine = { type: "command", command: `node ${dist}/finalize-reminder.js`, timeout: 30 };
        const hooks = {};
        for (const event of EVENTS) {
          hooks[event] = Array.from({ length: count / 4 }, (_, index) => ({
            matcher: `Tool${index}`,
            hooks: [{ type: "command", command: `'/usr/local/bin/notify' --channel ${index}`, timeout: 5 }],
          }));
        }
        if (kind === "adopted-move") hooks.Stop.push({ hooks: [mine] });
        fs.writeFileSync(settings, JSON.stringify({ hooks }, null, 2));
        const options = (place) => ({
          homeDirectory: root,
          platform: "linux",
          language: "en-US",
          repositoryRoot: checkout,
          target: { kind: "launcher", shimPath: `/opt/${place}/work-intelligence-launcher`, skillSourcePath: skill },
        });
        if (kind === "adopted-move") {
          const plan = setup.createAgentSetupPlan({ ...options("a"), adopt: { repositoryRoots: [checkout] } });
          setup.applyAgentSetupPlan(plan);
        }
        setup.createAgentSetupPlan(options("b"));
        const times = [];
        let plan;
        for (let turn = 0; turn < 7; turn += 1) {
          seen.reads = seen.bytes = 0;
          const from = performance.now();
          plan = setup.createAgentSetupPlan(options("b"));
          times.push(performance.now() - from);
        }
        const conflicts = plan.conflicts.length + plan.units.reduce((sum, unit) => sum + unit.conflicts.length, 0);
        const size = Math.round(fs.statSync(settings).size / 1000);
        console.log(
          [folder, kind, count, size, seen.reads, seen.bytes, median(times).toFixed(1), conflicts, plan.actions.length].join("\t"),
        );
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  }
}
