// Three gaps that exist without the unit design (the random histories found them). Each is shown with a fixed script.
//   node existing-gaps.mjs --variant=baseline | prototype
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "./build.mjs";

const variant =
  process.argv
    .slice(2)
    .find((a) => a.startsWith("--variant="))
    ?.slice(10) ?? "baseline";
const setup = await import(await build(variant));

function world() {
  const home = fs.mkdtempSync(join(tmpdir(), "setup-units-gap-"));
  process.on("exit", () => fs.rmSync(home, { recursive: true, force: true }));
  const checkout = join(home, "checkout");
  const database = join(checkout, "data/work-intelligence.sqlite");
  const skill = join(home, "app-skill.md");
  const write = (path, value) => {
    fs.mkdirSync(dirname(path), { recursive: true });
    fs.writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n");
  };
  write(database, "x");
  write(skill, "# skill\n");
  const journalPath = setup.agentSetupJournalPath(home);
  const options = (runtime, extra = {}) => ({
    homeDirectory: home,
    repositoryRoot: checkout,
    platform: "linux",
    language: "en-US",
    appDatabasePath: database,
    target: { kind: "launcher", shimPath: join(home, runtime, "work-intelligence-launcher"), skillSourcePath: skill },
    ...extra,
  });
  const run = (o, mode = "install") =>
    setup.applyAgentSetupTransaction(setup.createAgentSetupPlan(o, mode), { journalPath }).outcome;
  return { home, checkout, write, journalPath, options, run, read: (p) => fs.readFileSync(join(home, p), "utf8") };
}

{
  const w = world();
  const hook = { type: "command", command: `node '${w.checkout}/apps/mcp/dist/finalize-reminder.js'`, timeout: 77 };
  w.write(join(w.home, ".claude.json"), {
    mcpServers: {
      "work-intelligence": { command: "node", args: [`${w.checkout}/apps/mcp/dist/launcher.js`], env: { MINE: "1" } },
    },
  });
  w.write(join(w.home, ".claude/settings.json"), {
    hooks: { Stop: [{ hooks: [{ type: "command", command: "echo mine" }, hook] }] },
  });
  w.run(w.options("a", { adopt: { repositoryRoots: [w.checkout] } }));
  w.run(w.options("b"));
  const server = JSON.parse(w.read(".claude.json")).mcpServers["work-intelligence"];
  const stop = JSON.parse(w.read(".claude/settings.json"))
    .hooks.Stop.flatMap((g) => g.hooks)
    .find((h) => h.command.includes("finalize"));
  console.log(
    `G1 adopted entry, launcher moved: env kept=${server.env?.MINE === "1"} timeout kept=${stop.timeout === 77} registration moved=${server.command.includes("/b/")} hook moved=${stop.command.includes("/b/")}`,
  );
}
{
  const w = world();
  w.run(w.options("a"));
  fs.rmSync(join(w.home, ".work-intelligence-agent-setup.json"));
  const claude = JSON.parse(w.read(".claude.json"));
  delete claude.mcpServers["work-intelligence"];
  w.write(join(w.home, ".claude.json"), claude);
  w.run(w.options("b", { agents: ["claude-code"] }));
  const commands = JSON.parse(w.read(".claude/settings.json"))
    .hooks.Stop.flatMap((g) => g.hooks)
    .map((h) => h.command);
  console.log(
    `G2 unrecorded hook of another launcher: finalize hooks on Stop=${commands.length} (more than 1 runs the reminder twice)`,
  );
}
{
  const w = world();
  w.run(w.options("a"));
  w.run({ homeDirectory: w.home, repositoryRoot: w.home, platform: "linux", language: "en-US" }, "uninstall");
  // An early file, so the undo has already put the others back when it stops at this one.
  w.write(join(w.home, ".codex/config.toml"), 'mine = "1"\n');
  const undone = setup.undoAgentSetupOperation(w.journalPath, { homeDirectory: w.home }).status;
  const record = JSON.parse(w.read(".work-intelligence-agent-setup.json"));
  console.log(
    `G3 partly undone removal (${undone}): record has ${record.components.length} entries, names its folders=${record.codexHomeDirectory !== undefined}`,
  );
}
