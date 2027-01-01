// A tracked project, its database and a private temp directory, to start the hook reminders as processes (RT5-L4).
// Both reminders keep their markers under os.tmpdir(), in a directory of their own, so the temp directory says which of
// them ran. One Stop event is meant for both: the transcript has an edit in the tracked project (what the Claude hook
// answers with a block), and the Codex dirty marker already exists (what the Codex hook answers with a block). Each
// hook answers differently, and a bundle that ran the other one's main as well would print a second answer.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { spawnBounded } from "./bounded-process.js";
import { temporaryDirectoryEnvironment } from "./temporary-environment.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

const SESSION_ID = "hook-sandbox-session";
const WORK_INTELLIGENCE_LOCATIONS = new Set([
  "HOME",
  "USERPROFILE",
  "WORK_INTELLIGENCE_HOME",
  "WORK_INTELLIGENCE_CONFIG_DIR",
  "WORK_INTELLIGENCE_DB",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "TMPDIR",
  "TEMP",
  "TMP",
]);

export interface HookSandbox {
  /** What a hook prints for the Stop event, and its exit status. */
  run(script: string, options?: { env?: NodeJS.ProcessEnv }): { stdout: string; stderr: string; status: number | null };
  /** The files each reminder keeps in its marker directory of this sandbox (empty when it has no directory). */
  markers(): { claude: string[]; codex: string[] };
  /** The environment a command of the sandbox runs in: its database, its temp directory, its home. */
  environment(): NodeJS.ProcessEnv;
  dispose(): void;
}

export function hookSandbox(): HookSandbox {
  const base = makeTemporaryDirectory("wi-hook-sandbox-");
  const temporary = join(base, "tmp");
  const project = join(base, "project");
  for (const directory of [temporary, join(project, "src")]) mkdirSync(directory, { recursive: true });
  const database = join(base, "hooks.sqlite");
  const store = new WorkIntelligenceStore(database);
  const added = store.addProject("Hook sandbox", project);
  store.updateProject(added.id, { status: "tracked" });
  store.close();
  // 繁體中文, as in isolated-environment.ts: the hooks of the sandbox have their own config directory.
  mkdirSync(join(base, ".work-intelligence"));
  writeFileSync(join(base, ".work-intelligence", "display-language.json"), '{"language":"zh-TW"}\n');
  const user = createHash("sha256").update(userInfo().username).digest("hex").slice(0, 12);
  const directories = {
    claude: join(temporary, `work-intelligence-finalize-reminder-${user}`),
    codex: join(temporary, `work-intelligence-codex-reminder-${user}`),
  };
  // The Codex reminder fires when its dirty marker exists and it has not reminded yet.
  mkdirSync(directories.codex, { recursive: true, mode: 0o700 });
  writeFileSync(join(directories.codex, `${createHash("sha256").update(SESSION_ID).digest("hex")}.dirty`), "", {
    mode: 0o600,
  });
  const transcript = join(base, "transcript.jsonl");
  writeFileSync(
    transcript,
    `${[
      { type: "user", timestamp: "2026-09-27T00:10:00.000Z", message: { content: "task" } },
      {
        type: "assistant",
        message: {
          content: [{ type: "tool_use", name: "Edit", input: { file_path: join(project, "src", "a.ts") } }],
        },
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n")}\n`,
  );
  const stop = JSON.stringify({
    session_id: SESSION_ID,
    cwd: project,
    transcript_path: transcript,
    hook_event_name: "Stop",
  });
  const environment = (): NodeJS.ProcessEnv => {
    const inherited = { ...process.env };
    for (const name of Object.keys(inherited))
      if (WORK_INTELLIGENCE_LOCATIONS.has(name.toUpperCase())) delete inherited[name];
    return {
      ...inherited,
      HOME: base,
      USERPROFILE: base,
      WORK_INTELLIGENCE_CONFIG_DIR: join(base, ".work-intelligence"),
      WORK_INTELLIGENCE_DB: database,
      CODEX_HOME: join(base, ".codex"),
      CLAUDE_CONFIG_DIR: join(base, ".claude"),
      ...temporaryDirectoryEnvironment(temporary),
    };
  };
  const listed = (directory: string): string[] => {
    try {
      return readdirSync(directory).sort();
    } catch {
      return [];
    }
  };
  return {
    run: (script, options = {}) => {
      const result = spawnBounded(process.execPath, [script], {
        input: stop,
        env: options.env ?? environment(),
        cwd: base,
      });
      return { stdout: result.stdout, stderr: result.stderr, status: result.status };
    },
    markers: () => ({
      claude: listed(directories.claude).map((name) => name.replace(/^[0-9a-f]{64}/, "<key>")),
      codex: listed(directories.codex).map((name) => name.replace(/^[0-9a-f]{64}/, "<key>")),
    }),
    environment,
    dispose: () => rmSync(base, { recursive: true, force: true }),
  };
}
