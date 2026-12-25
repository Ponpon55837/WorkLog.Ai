// The acceptance scenes of #682 as fixed scripts. On `baseline` they show today's behaviour, on `prototype` the design's.
//   node acceptance.mjs --variant=baseline | prototype
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "./build.mjs";

const variant =
  process.argv
    .slice(2)
    .find((a) => a.startsWith("--variant="))
    ?.slice(10) ?? "prototype";
const setup = await import(await build(variant));

function world() {
  const home = fs.mkdtempSync(join(tmpdir(), "setup-units-accept-"));
  process.on("exit", () => fs.rmSync(home, { recursive: true, force: true }));
  const database = join(home, "checkout/data/work-intelligence.sqlite");
  const skill = join(home, "app-skill.md");
  const write = (path, value) => {
    fs.mkdirSync(dirname(join(home, path)), { recursive: true });
    fs.writeFileSync(join(home, path), value);
  };
  write("checkout/data/work-intelligence.sqlite", "x");
  write("app-skill.md", "# skill 1\n");
  const journalPath = setup.agentSetupJournalPath(home);
  const install = {
    homeDirectory: home,
    repositoryRoot: join(home, "checkout"),
    platform: "linux",
    language: "zh-TW",
    appDatabasePath: database,
    target: { kind: "launcher", shimPath: join(home, "runtime/work-intelligence-launcher"), skillSourcePath: skill },
  };
  const uninstall = { homeDirectory: home, repositoryRoot: home, platform: "linux", language: "zh-TW" };
  const plan = (mode) => setup.createAgentSetupPlan(mode === "install" ? install : uninstall, mode);
  const apply = (p) => {
    if (setup.isPlanCurrent && !setup.isPlanCurrent(p, p.mode === "install" ? install : uninstall))
      return "refused (changed since the preview)";
    return setup.applyAgentSetupTransaction(p, { journalPath }).outcome;
  };
  const read = (path) => (fs.existsSync(join(home, path)) ? fs.readFileSync(join(home, path), "utf8") : null);
  return { write, plan, apply, read };
}
function result(plan) {
  const units = plan.units ?? [];
  const written = units.filter((u) => u.changed).length;
  const kept = units.filter((u) => u.conflicts.length);
  return plan.units
    ? `已寫入 ${written} 項；${kept.length} 項保留未動${kept.map((u) => `\n     ${u.id}：${u.conflicts.join("；")}`).join("")}`
    : `衝突 ${plan.conflicts.length}：${plan.conflicts.join("；")}`;
}
const FILES = [
  ".agents/skills/work-intelligence/SKILL.md",
  ".codex/skills/work-intelligence/SKILL.md",
  ".claude/skills/work-intelligence/SKILL.md",
  ".claude.json",
  ".claude/settings.json",
  ".codex/config.toml",
  ".codex/hooks.json",
];
const show = (w) => FILES.map((f) => `     ${w.read(f) === null ? "沒有" : "存在"}  ${f}`).join("\n");
const HAND = '[mcp_servers.work-intelligence]\ncommand = "/opt/mine"\nargs = ["mcp"]\n';

console.log(`variant=${variant}`);
{
  const w = world();
  w.write(".codex/config.toml", HAND);
  const p = w.plan("install");
  console.log(
    `(a)(b) Codex 有手寫登錄：${w.apply(p)}\n   ${result(p)}\n${show(w)}\n     config.toml 一字未動：${w.read(".codex/config.toml") === HAND}`,
  );
  const again = w.plan("install");
  console.log(
    `(d) 再預覽一次：要寫 ${again.mutations.length} 個檔案，仍保留 ${(again.units ?? []).filter((u) => u.conflicts.length).length} 項`,
  );
}
{
  const w = world();
  w.apply(w.plan("install"));
  w.write("app-skill.md", "# skill 2\n");
  const p = w.plan("install");
  w.write(FILES[2], "# mine\n");
  const outcome = w.apply(p);
  console.log(`(c) 預覽後使用者改了一個技能檔：${outcome}；其他技能檔仍是舊版：${w.read(FILES[0]) === "# skill 1\n"}`);
}
{
  const w = world();
  w.apply(w.plan("install"));
  w.write(FILES[2], "# mine\n");
  const p = w.plan("uninstall");
  console.log(`移除，使用者改過 Claude 技能檔：${w.apply(p)}\n   ${result(p)}\n${show(w)}`);
}
