/**
 * Runs the real Claude Code and Codex CLIs in a throwaway home and counts what they load: MCP servers named
 * work-intelligence, their tools, skills, and finalize-reminder hooks. Claude Code talks to a stub of the Messages API on
 * 127.0.0.1 that answers "ok"; Codex is only asked over its app-server protocol. No model is called and no proxy or
 * credential variable is passed on.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { clearTimeout, setTimeout } from "node:timers";

/**
 * CLAUDE_CONFIG_DIR is set only when asked: with it Claude Code reads `<dir>/.claude.json` instead of `~/.claude.json`.
 * Without it every path still resolves inside `home`, because nothing of this process's environment is passed on.
 */
export function homeEnvironment(home, { claudeConfigDirectory } = {}) {
  return {
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: join(home, ".codex"),
    ...(claudeConfigDirectory ? { CLAUDE_CONFIG_DIR: claudeConfigDirectory } : {}),
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    LANG: "C.UTF-8",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}

export function run(command, args, environment, cwd) {
  const result = spawnSync(command, args, { env: environment, cwd, encoding: "utf8", timeout: 60_000, input: "" });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}

function sse(response, events) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
}

async function stubMessagesApi() {
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      if (!request.url.startsWith("/v1/messages") || request.url.includes("count_tokens")) {
        response.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":1}');
        return;
      }
      const usage = { input_tokens: 1, output_tokens: 1 };
      sse(response, [
        {
          type: "message_start",
          message: {
            id: "msg_stub",
            type: "message",
            role: "assistant",
            model: "stub",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage,
          },
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
        { type: "message_stop" },
      ]);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

/**
 * One `claude -p` turn: what the init event lists, and every hook that ran at Stop with its result. A server still
 * "pending" in that event has no tools yet, so the turn says nothing about it and is taken again.
 */
export async function claudeSees(claude, home, cwd, options = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const seen = await claudeTurn(claude, home, cwd, options);
    if (attempt === 4 || !seen.servers.some((server) => server.endsWith(": pending"))) return seen;
  }
}

async function claudeTurn(claude, home, cwd, options) {
  const api = await stubMessagesApi();
  try {
    const child = spawn(claude, ["-p", "hi", "--output-format", "stream-json", "--verbose", "--include-hook-events"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...homeEnvironment(home, options),
        ANTHROPIC_BASE_URL: api.url,
        ANTHROPIC_API_KEY: "stub",
        MCP_CONNECTION_NONBLOCKING: "0",
      },
    });
    const events = [];
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        events.push(JSON.parse(line));
      } catch {
        // Not an event.
      }
    });
    const timer = setTimeout(() => child.kill(), 60_000);
    const code = await new Promise((resolve) => child.on("close", resolve));
    clearTimeout(timer);
    const init = events.find((event) => event.subtype === "init") ?? {};
    const own = (name) => /work-intelligence/.test(name);
    const stops = events.filter((event) => event.subtype === "hook_response" && event.hook_event === "Stop");
    return {
      code,
      servers: (init.mcp_servers ?? [])
        .filter((server) => own(server.name))
        .map((server) => `${server.name}: ${server.status}`),
      tools: (init.tools ?? []).filter(own).length,
      skills: (init.skills ?? init.slash_commands ?? []).filter((name) =>
        /work-intelligence|worklog-report|dashboard/.test(name),
      ),
      stopHooks: stops.map((event) => ({
        outcome: event.outcome,
        exitCode: event.exit_code,
        stderr: (event.stderr ?? "").trim().slice(0, 160),
      })),
      ...(init.tools ? {} : { stderr: stderr.slice(0, 400) }),
    };
  } finally {
    api.close();
  }
}

/** Codex's own listing of MCP servers, skills and hooks for `cwd`, over `codex app-server`. */
export async function codexSees(codex, home, cwd, { trustHooks = false } = {}) {
  const child = spawn(codex, ["app-server"], { cwd, env: homeEnvironment(home), stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map();
  let id = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id !== undefined && waiting.has(message.id)) waiting.get(message.id)(message);
  });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      id += 1;
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 40_000);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        if (message.error) reject(new Error(`${method}: ${message.error.message}`));
        else resolve(message.result);
      });
      send({ id, method, params });
    });
  try {
    await call("initialize", {
      clientInfo: { name: "stub", title: null, version: "0" },
      capabilities: { experimentalApi: true },
    });
    send({ method: "initialized" });
    const listHooks = async () =>
      (await call("hooks/list", { cwds: [cwd] })).data
        .flatMap((entry) => entry.hooks)
        .filter((hook) => /finalize-reminder|work-intelligence/.test(hook.command ?? ""));
    let hooks = await listHooks();
    if (trustHooks) {
      // What /hooks > Trust stores.
      await call("config/value/write", {
        keyPath: "hooks.state",
        value: Object.fromEntries(hooks.map((hook) => [hook.key, { trusted_hash: hook.currentHash }])),
        mergeStrategy: "upsert",
      });
      hooks = await listHooks();
    }
    const servers = (await call("mcpServerStatus/list", { cursor: null, limit: null })).data.filter((server) =>
      /work-intelligence/.test(server.name),
    );
    const skills = (await call("skills/list", { cwds: [cwd], forceReload: true })).data
      .flatMap((entry) => entry.skills)
      .filter((skill) => /work-intelligence|worklog-report|dashboard/.test(skill.name));
    const stops = hooks.filter((hook) => hook.eventName === "stop");
    return {
      servers: servers.map((server) => `${server.name}${server.pluginId ? ` (${server.pluginId})` : ""}`),
      tools: servers.reduce((total, server) => total + Object.keys(server.tools ?? {}).length, 0),
      skills: skills.map((skill) => `${skill.name}${skill.pluginId ? ` (${skill.pluginId})` : ""}`),
      hooks: hooks.length,
      stopHooks: stops.map((hook) => `${hook.source}: ${hook.trustStatus}`),
    };
  } finally {
    child.kill();
  }
}

export function newHome(root, name) {
  const home = join(root, name);
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });
  // Answers the first-run questions so that `claude` starts without a terminal.
  for (const file of [".claude.json", ".claude/.claude.json"]) {
    writeFileSync(join(home, file), '{"hasCompletedOnboarding":true}\n');
  }
  return home;
}
