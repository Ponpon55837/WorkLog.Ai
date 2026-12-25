#!/usr/bin/env node
/**
 * What a git marketplace user gets when the repository drops the plugin, and what each removal command leaves behind.
 * The repository is served over git's smart HTTP on 127.0.0.1, because both CLIs refuse `file://`.
 *
 *   node docs/experiments/plugin-removal/git-marketplace.mjs --claude <claude> --codex <codex> --plugin-checkout <dir>
 *     --runtime-root <dir> --scratch <dir>
 *
 * The options are those of migrate.mjs. Needs `pnpm build`.
 *
 * gone: the new version has no marketplace file. empty: it keeps both files with an empty plugin list.
 */
import { spawn } from "node:child_process";
import { Buffer } from "node:buffer";
import console from "node:console";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { parseArgs } from "node:util";
import { publishIntegrationRecord } from "../../../packages/desktop-core/dist/integration/record.js";
import { claudeSees, codexSees, homeEnvironment, newHome, run } from "./hosts.mjs";

const { values } = parseArgs({
  options: Object.fromEntries(
    ["claude", "codex", "plugin-checkout", "runtime-root", "scratch"].map((name) => [name, { type: "string" }]),
  ),
});
const claude = resolve(values.claude);
const codex = resolve(values.codex);
const scratch = mkdtempSync(join(resolve(values.scratch), "git-marketplace-"));
const PLUGIN = "work-intelligence@worklog-ai";

/** `git http-backend` as CGI. */
function serveRepositories(root) {
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const backend = spawn("git", ["http-backend"], {
      env: {
        PATH: "/usr/bin:/bin",
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
        HTTP_GIT_PROTOCOL: request.headers["git-protocol"] ?? "",
      },
    });
    request.pipe(backend.stdin);
    const chunks = [];
    backend.stdout.on("data", (chunk) => chunks.push(chunk));
    backend.on("close", () => {
      const answer = Buffer.concat(chunks);
      const end = answer.indexOf("\r\n\r\n");
      const headers = answer
        .subarray(0, end)
        .toString()
        .split("\r\n")
        .map((line) => line.split(/: (.*)/));
      const status = headers.find(([name]) => name === "Status");
      response.writeHead(
        status ? Number.parseInt(status[1], 10) : 200,
        Object.fromEntries(headers.filter(([name]) => name !== "Status").map(([name, value]) => [name, value])),
      );
      response.end(answer.subarray(end + 4));
    });
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

const print = (step, value) => console.log(`${step} ${JSON.stringify(value)}`);
const lines = ({ status, output }) => ({
  status,
  output: output
    .replaceAll(scratch, "~")
    .split("\n")
    .filter((line) => !line.includes("PATH aliases")),
});

async function dropped(mode, port) {
  const home = newHome(scratch, `home-${mode}`);
  const project = join(home, "project");
  mkdirSync(project);
  // The plugin's launcher finds the App's runtime through this record, as on a computer with the App.
  await publishIntegrationRecord(join(home, ".work-intelligence", "desktop-integration.json"), {
    runtimeRoot: resolve(values["runtime-root"]),
    appExecutable: process.execPath,
    appVersion: "0.0.0",
  });
  const cli = (command, ...args) => run(command, args, homeEnvironment(home), project);
  const repository = join(scratch, "served", mode);
  mkdirSync(repository, { recursive: true });
  for (const path of ["plugins", ".claude-plugin", ".agents"]) {
    cpSync(join(resolve(values["plugin-checkout"]), path), join(repository, path), { recursive: true });
  }
  const git = (...args) => {
    const identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    const result = run("git", [...identity, ...args], homeEnvironment(home), repository);
    if (result.status !== 0) throw new Error(result.output);
  };
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "with the plugin");
  const url = `http://127.0.0.1:${port}/${mode}/.git`;
  // Not run(): the server that answers lives in this process, so the CLIs must not block it.
  const remote = (command, ...args) =>
    new Promise((done) => {
      const child = spawn(command, args, {
        cwd: project,
        env: homeEnvironment(home),
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output += chunk));
      child.on("close", (status) => done({ status, output: output.trim() }));
    });
  await remote(claude, "plugin", "marketplace", "add", url);
  await remote(claude, "plugin", "install", PLUGIN);
  await remote(codex, "plugin", "marketplace", "add", url);
  await remote(codex, "plugin", "add", PLUGIN);

  rmSync(join(repository, "plugins"), { recursive: true });
  if (mode === "gone") {
    rmSync(join(repository, ".claude-plugin"), { recursive: true });
    rmSync(join(repository, ".agents/plugins"), { recursive: true });
  } else {
    const empty = { name: "worklog-ai", owner: { name: "x" }, forceRemoveDeletedPlugins: true, plugins: [] };
    writeFileSync(join(repository, ".claude-plugin/marketplace.json"), JSON.stringify(empty));
    writeFileSync(
      join(repository, ".agents/plugins/marketplace.json"),
      JSON.stringify({ name: "worklog-ai", plugins: [] }),
    );
  }
  git("add", "-A");
  git("commit", "-qm", "without the plugin");
  print(
    `${mode} | claude | marketplace update`,
    lines(await remote(claude, "plugin", "marketplace", "update", "worklog-ai")),
  );
  print(`${mode} | claude | loads`, await claudeSees(claude, home, project));
  print(`${mode} | codex  | marketplace upgrade`, lines(await remote(codex, "plugin", "marketplace", "upgrade")));
  print(`${mode} | codex  | loads`, await codexSees(codex, home, project));

  if (mode !== "gone") return;
  print(
    "removal | claude | marketplace remove only",
    lines(cli(claude, "plugin", "marketplace", "remove", "worklog-ai")),
  );
  print("removal | claude | loads", await claudeSees(claude, home, project));
  print(
    "removal | codex  | marketplace remove only",
    lines(cli(codex, "plugin", "marketplace", "remove", "worklog-ai")),
  );
  print("removal | codex  | loads", await codexSees(codex, home, project));
  print("removal | codex  | config.toml", { text: readFileSync(join(home, ".codex/config.toml"), "utf8") });
  print("removal | codex  | then plugin remove", lines(cli(codex, "plugin", "remove", PLUGIN)));
  print("removal | codex  | loads", await codexSees(codex, home, project));
  print("removal | codex  | config.toml", { text: readFileSync(join(home, ".codex/config.toml"), "utf8") });
}

mkdirSync(join(scratch, "served"));
const server = await serveRepositories(join(scratch, "served"));
try {
  await Promise.all(["gone", "empty"].map((mode) => dropped(mode, server.address().port)));
} finally {
  server.close();
  rmSync(scratch, { recursive: true, force: true });
}
