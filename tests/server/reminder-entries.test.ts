import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, stop } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleGroups, bundleOptions } from "../../scripts/bundle.mjs";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { hookSandbox } from "../helpers/hook-sandbox.js";
import { PROCESS_TIMEOUT_MS } from "../helpers/process-limit.js";
import { temporaryDirectoryEnvironment } from "../helpers/temporary-environment.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// esbuild keeps a process running for the next build.
afterAll(() => stop());

const sources = resolve(fileURLToPath(new URL("../../apps/mcp/src", import.meta.url)));
/** The hooks' own build, as scripts/build-standalone.mjs makes it. */
const [, ENTRIES = []] = bundleGroups(["index", "finalize-reminder", "codex-finalize-reminder"]);
let output: string;
let dist: string;

/** A followed linked worktree of a tracked project, with an edit in it: the one place a hook loads more to answer. */
async function followedWorktree(base: string) {
  const project = join(base, "project");
  const worktree = join(base, "worktree");
  mkdirSync(project);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", project, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "start");
  git("worktree", "add", "-q", worktree);
  const database = join(base, "hooks.sqlite");
  const store = new WorkIntelligenceStore(database);
  const added = store.addProject("Followed", project);
  store.updateProject(added.id, { status: "tracked" });
  await store.setProjectFollowWorktrees(added.id, true);
  store.close();
  const transcript = join(base, "transcript.jsonl");
  const edit = { type: "tool_use", name: "Edit", input: { file_path: join(worktree, "a.ts") } };
  writeFileSync(transcript, `${JSON.stringify({ type: "assistant", message: { content: [edit] } })}\n`);
  const event = { session_id: "s", cwd: worktree, transcript_path: transcript, hook_event_name: "Stop" };
  return { database, input: JSON.stringify(event) };
}

beforeAll(async () => {
  output = makeTemporaryDirectory("work-intelligence-reminder-bundle-");
  // The standalone package's layout: each entry reads the Node.js minimum from the package.json three folders up.
  const { engines } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    engines: { node: string };
  };
  writeFileSync(join(output, "package.json"), JSON.stringify({ type: "module", engines }));
  dist = join(output, "apps/mcp/dist");
  await build({
    ...bundleOptions,
    entryPoints: ENTRIES.map((name) => join(sources, `${name}.ts`)),
    outdir: dist,
  });
}, 120_000);

afterAll(() => {
  rmSync(output, { recursive: true, force: true });
});

// The bundle builds each reminder from its own entry file, and the two share the same finalize-reminder module: an entry
// that ran its main from inside that module would run in both (RT5-L4). One Stop event is meant for both reminders; each
// answers it differently and keeps its markers in a directory of its own, so these say which of them ran.
describe("the bundled reminder entries", () => {
  it.each([
    [
      "finalize-reminder runs the Claude reminder and not the Codex one",
      "finalize-reminder",
      { claude: ["<key>"], codex: ["<key>.dirty"] },
    ],
    [
      "codex-finalize-reminder runs the Codex reminder and not the Claude one",
      "codex-finalize-reminder",
      { claude: [], codex: ["<key>.dirty", "<key>.reminded"] },
    ],
  ] as const)("%s", (_, name, markers) => {
    const sandbox = hookSandbox();
    try {
      const run = sandbox.run(join(dist, `${name}.js`));
      expect(run.status, run.stderr).toBe(0);
      // One answer, not two: a second main would print a second line.
      const answer = JSON.parse(run.stdout) as Record<string, unknown>;
      expect(answer).toMatchObject({ decision: "block" });
      expect("hookSpecificOutput" in answer).toBe(name === "finalize-reminder");
      expect(sandbox.markers()).toEqual(markers);
    } finally {
      sandbox.dispose();
    }
  });

  it("the hooks answer in a followed worktree, loading what that takes from the built files", async () => {
    const base = makeTemporaryDirectory("work-intelligence-followed-");
    try {
      const { database, input } = await followedWorktree(base);
      const temporary = join(base, "tmp");
      mkdirSync(temporary);
      const env = {
        ...process.env,
        HOME: base,
        USERPROFILE: base,
        WORK_INTELLIGENCE_CONFIG_DIR: join(base, ".work-intelligence"),
        CLAUDE_CONFIG_DIR: join(base, ".claude"),
        WORK_INTELLIGENCE_DB: database,
        ...temporaryDirectoryEnvironment(temporary),
      };
      const script = join(dist, "finalize-reminder.js");
      const run = spawnSync(process.execPath, [script], { input, env, encoding: "utf8", timeout: PROCESS_TIMEOUT_MS });
      expect(JSON.parse(run.stdout || "null")).toMatchObject({ decision: "block" });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 60_000);

  it.each(["finalize-reminder.js", "codex-finalize-reminder.js"])(
    "%s asks the system its language only when it has something to say",
    (file) => {
      const sandbox = hookSandbox();
      try {
        const env = sandbox.environment();
        rmSync(join(env.WORK_INTELLIGENCE_CONFIG_DIR!, "display-language.json"));
        const probe = join(env.HOME!, "count-intl.mjs");
        writeFileSync(
          probe,
          `const Real = Intl.DateTimeFormat;
Intl.DateTimeFormat = function (...args) { process.stderr.write("asked\\n"); return Reflect.construct(Real, args); };\n`,
        );
        env.NODE_OPTIONS = `--import=${pathToFileURL(probe).href}`;
        const script = join(dist, file);
        const spoken = sandbox.run(script, { env });
        expect(spoken.stdout).toContain('"block"');
        expect(spoken.stderr).toContain("asked");
        // The same Stop again: the reminder was given, so this one says nothing.
        const silent = sandbox.run(script, { env });
        expect([silent.status, silent.stdout, silent.stderr]).toEqual([0, "", ""]);
      } finally {
        sandbox.dispose();
      }
    },
    60_000,
  );
});
