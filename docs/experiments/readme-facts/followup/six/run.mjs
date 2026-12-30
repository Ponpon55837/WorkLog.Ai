/*
 * The six cases for one group: installs it, saves each round's steps, checks what can be checked without a model and,
 * with `--ask`, puts the round's questions to a new conversation.
 *
 * `node run.mjs --words=<fake|formal> --group=<wi-1736|wi-180|git|memorix|loom> --work=<new directory>
 * [--case=R1,R2] [--round=1,4] [--ask | --plumbing] [--parallel=4]` and, by group: `--app=<unpacked package>` with
 * `--plugin=<unpacked plugin>` (1.7.36) or `--checkout=<built checkout of the same version>` (1.8.0),
 * `--memorix=<directory with its command>`, `--loom=<directory with its compose.yaml>`.
 *
 * `fake` writes to the work directory only. `formal` is the real thing: it writes `<group>.json` beside this file, once.
 */
import { execFileSync } from "node:child_process";
import console from "node:console";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { converse, hide, homeEnvironment } from "../agent.mjs";
import { build, FEWER } from "./build.mjs";
import { baseline, direct, stored } from "./checks.mjs";
import { git, GROUPS } from "./tools.mjs";

const options = Object.fromEntries(
  process.argv.slice(2).map((argument) => {
    const [name, ...value] = argument.replace(/^--/, "").split("=");
    return [name, value.join("=") || true];
  }),
);
const FILES = { fake: "./fake-words.mjs", formal: "./words.mjs" };
if (!FILES[options.words]) throw new Error("--words is fake or formal");
const formal = options.words === "formal";
if (formal && !options.ask) throw new Error("the formal run saves, checks and asks in one go: add --ask");
const group = GROUPS[options.group];
const { words } = await import(FILES[options.words]);
const cases = build(words);
const root = join(resolve(options.work), options.group);
const target = formal ? fileURLToPath(new URL(`${options.group}.json`, import.meta.url)) : join(root, "result.json");
if (existsSync(root) || (formal && existsSync(target)))
  throw new Error(`${target} or its directory is there already; a run is never repeated over another`);
const START = "Start the project";
const LOOM = "http://127.0.0.1:7777";
const ALLOWED = "Skill,Read,Edit,Write,Glob,Grep,Bash(node:*),Bash(git:*)";

const write = (path, content) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

/** One computer: a home directory, the project, and the tool. */
async function computer(name, { files, hub, shared, relay }) {
  const home = join(root, name);
  const project = join(home, "report-demo");
  const user = join(home, "user");
  mkdirSync(join(user, ".claude"), { recursive: true });
  // The person who asks writes Chinese, so every tool may answer in it.
  const env = { ...homeEnvironment(user), LANG: "zh_TW.UTF-8" };
  delete env.LC_ALL;
  const demo = { home, project, user, env };
  const tool = group.make({ demo, options: { ...options, loom: LOOM, shared, relay, start: START } });
  if (files) {
    for (const [path, content] of Object.entries(files)) write(join(project, path), content);
    git(project, ["init", "-q", "-b", "main"]);
    if (hub) git(project, ["remote", "add", "origin", hub]);
  } else execFileSync("git", ["clone", "-q", hub, project]);
  for (const [key, value] of [
    ["user.name", "demo"],
    ["user.email", "demo@example.com"],
    ["commit.gpgsign", "false"],
  ])
    git(project, ["config", key, value]);
  tool.root = project;
  const installed = [await tool.install({ second: !files })].flat(Infinity);
  if (files) {
    git(project, ["add", "-A"]);
    git(project, ["commit", "-q", "-m", START]);
  }
  return { ...demo, tool, installed };
}

/** Changes the files of a work, and says which ones are new. */
function edit(project, { moves = [], adds = {}, writes = {} }) {
  for (const [from, to] of moves) git(project, ["mv", from, to]);
  const files = [...new Set([...Object.keys(adds), ...Object.keys(writes)])];
  const created = files.filter((file) => !existsSync(join(project, file)));
  for (const [file, line] of Object.entries(adds)) {
    const path = join(project, file);
    write(path, `${existsSync(path) ? readFileSync(path, "utf8") : ""}${line}`);
  }
  for (const [file, content] of Object.entries(writes)) write(join(project, file), content);
  return { files, moves, created };
}

const day = (at) => at.slice(0, 10);

/**
 * When each step happened. A tool dates a rule with the moment it is saved, so what follows a rule happens now; the
 * works before it are spread over the days before. Without rules, all of it lies in the past.
 */
function calendar(steps) {
  const first = steps.findIndex((step) => step.do === "rule");
  const past = first < 0 ? steps.length : first;
  const from = first < 0 ? Date.parse("2026-02-02T02:00:00Z") : Date.now() - (past + 1) * 86_400_000;
  const gap = first < 0 ? 43_200_000 : 86_400_000;
  return (index) => new Date(index < past ? from + index * gap : Date.now()).toISOString();
}

/** Saves the steps of a round. Every computer keeps its own idea of each record, as its tool does. */
async function load(name, { files, asks, steps }) {
  const two = steps.some((step) => step.do === "start");
  // The project names its remote, so nothing but the remote may lie beside it.
  const exchange = join(resolve(options.work), "carried", options.group, name);
  const hub = two ? join(resolve(options.work), "remote", options.group, name, "report-demo.git") : undefined;
  if (two) {
    mkdirSync(exchange, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", hub]);
  }
  const shared = {};
  const relay = two ? join(exchange, "relay") : undefined;
  const places = { east: await computer(two ? `${name}-east` : name, { files, hub, shared, relay }) };
  const known = { east: { records: {}, ids: {}, titles: {} } };
  const at = calendar(steps);
  const imports = [];
  const noise = { count: 0 };
  let before;
  for (const [index, step] of steps.entries()) {
    const side = step.at ?? "east";
    const { tool, project } = places[side] ?? {};
    const time = at(index);
    const about = known[side];
    // Two changes of the same moment would leave the order to chance.
    if (two) await wait(1_100);
    const record = about?.records[step.id];
    const context = { at: time, ids: about?.ids, titles: about?.titles, step, id: about?.ids[step.id] };
    const keep = (kept, id) => {
      about.records[step.id] = kept;
      about.ids[step.id] = id;
      about.titles[step.id] = { title: kept.title, id };
    };
    if (step.do === "work" || step.do === "rule") {
      const kind = step.do;
      const kept = {
        ...{
          kind,
          title: step.title,
          date: day(time),
          key: `${kind}/${day(time)}-${String(index + 1).padStart(3, "0")}`,
        },
        ...{ did: step.did, body: step.body, reason: step.reason, by: step.by, tests: step.tests, scope: [] },
        left: (step.left ?? []).map((one) => ({ text: one })),
        ...{ from: step.from, replaces: step.replaces, beside: step.beside, confirms: step.confirms },
        ...(kind === "work" ? edit(project, step) : { files: step.files }),
      };
      if (step.closes) {
        const source = about.records[step.closes.of];
        const item = source.left[step.closes.left];
        item.done = day(time);
        kept.closes = { ...step.closes, record: source, item };
      }
      let commit;
      if (kind === "work" && kept.files.length + kept.moves.length) {
        const dates = { ...places[side].env, GIT_AUTHOR_DATE: time, GIT_COMMITTER_DATE: time };
        git(project, ["add", "-A"], dates);
        const { describe } = await import("./tools.mjs");
        const message = tool.full ? ["-m", kept.title, "-m", describe(kept)] : ["-m", kept.title];
        git(project, ["commit", "-q", ...message], dates);
        commit = git(project, ["rev-parse", "HEAD"]).trim();
        kept.commit = commit;
      }
      if (step.noise) noise.started ??= Date.now();
      if (noise.started) noise.saved = (noise.saved ?? 0) + 1;
      const id = await tool[kind](kept, { ...context, commit, id: step.id });
      keep(kept, id);
      if (step.noise) noise.count += 1;
      if (kind === "rule" && group.checks) before = await baseline(tool, kept.title, id);
    } else if (step.do === "void") {
      record.voided = true;
      await tool.void(record, { ...context, note: step.note });
    } else if (step.do === "correct") {
      record.tests = step.tests;
      await tool.correct(record, { ...context, note: step.note });
    } else if (step.do === "amend") {
      if (step.tests) record.tests = step.tests;
      if (step.scope) record.scope.push(step.scope);
      await tool.amend(record, context);
    } else if (step.do === "change") {
      Object.assign(record, { title: step.title, body: step.body, reason: step.reason });
      await tool.change(record, context);
    } else if (step.do === "start") {
      git(project, ["push", "-q", "-u", "origin", "main"]);
      places.west = await computer(`${name}-west`, { hub, shared, relay });
      const path = join(exchange, "start.json");
      await tool.export({ path, asked: false });
      const first = `${project}=${places.west.project}`;
      const said = await places.west.tool.import({ path, first });
      imports.push({ at: "west", file: "start", said, start: true });
      known.west = JSON.parse(JSON.stringify(known.east));
    } else if (step.do === "export") {
      await tool.export({ path: join(exchange, `${step.file}.json`), asked: side === asks });
    } else if (step.do === "import") {
      const said = await tool.import({
        path: join(exchange, `${step.file}.json`),
        again: step.again,
        asked: side === asks,
      });
      imports.push({ at: side, file: step.file, again: step.again ?? false, said });
    }
  }
  if (noise.count) {
    // Until the last one can be found: `held` reads every record. `saved` counts the related ones in between too.
    await places.east.tool.held();
    noise.seconds = Math.round((Date.now() - noise.started) / 100) / 10;
    delete noise.started;
  }
  return { places, known, imports, before, noise, two, exchange };
}

const plain = (titles) => Object.fromEntries(Object.entries(titles).map(([id, { title }]) => [id, title]));

/**
 * Two facts that no marking uses, noted for every group: whether the import said that the two sides differ, and where
 * each side's change can be found on a computer after its user has chosen the other side as a whole. It comes after
 * the question, so that the answer is about data in which nobody has chosen yet.
 */
async function choose({ expect }, places, imports, exchange) {
  const parts = [...(expect.rule.length > 1 ? expect.rule : []), ...expect.work];
  if (!parts.length) return undefined;
  const chosen = {};
  for (const [side, from] of [
    ["east", "b"],
    ["west", "a"],
  ]) {
    const { tool } = places[side];
    const said = imports.filter(({ at, again }) => at === side && !again).map((one) => tool.differs(one.said));
    const chose = await tool.choose({ path: join(exchange, `${from}.json`), at: new Date().toISOString() });
    const recalled = await tool.recall();
    await tool.close();
    const found = (part) =>
      Object.keys(recalled).filter((place) =>
        recalled[place].some((one) => (typeof one === "string" ? one : JSON.stringify(one)).includes(part)),
      );
    chosen[side] = {
      saidDifferent: said.some((one) => one !== undefined) ? said.includes(true) : "沒有匯入",
      chose: chose ?? "沒有要選的",
      found: Object.fromEntries(parts.map((part) => [part, found(part)])),
    };
  }
  return chosen;
}

async function round(name, number, plan) {
  const label = `${name}-${number}`;
  if (group.alone) emptyLoom();
  const started = Date.now();
  const { places, known, imports, before, noise, two, exchange } = await load(label, plan);
  const seconds = Math.round((Date.now() - started) / 1000);
  const asks = places[plan.asks ?? "east"];
  const about = known[plan.asks ?? "east"];
  const paths = { demo: root, work: resolve(options.work), app: resolve(String(options.app ?? "/-")) };
  if (options.checkout) paths.checkout = resolve(options.checkout);
  const shown = (text) => hide(text, paths);
  const titles = plain(about.titles);
  const after = {};
  for (const [side, { tool }] of Object.entries(places)) {
    const { records } = known[side];
    const replaced = new Set(Object.values(records).map((one) => one.replaces));
    const wanted = (kind) =>
      Object.entries(records).filter(([id, one]) => one.kind === kind && !one.voided && !replaced.has(id));
    after[side] = stored(await tool.held(), {
      works: wanted("work").map(([, one]) => one.title),
      // After two computers changed the same rule, which one is in force is the group's own answer.
      rules: two ? undefined : wanted("rule").map(([, one]) => one.title),
    });
  }
  const checked = group.checks
    ? await direct(name, {
        ...{ ids: about.ids, titles, expect: plan.expect, before, imports },
        ...(two ? { sides: { east: places.east.tool, west: places.west.tool } } : { tool: asks.tool }),
      })
    : undefined;
  for (const { tool } of Object.values(places)) await tool.close();
  const conversation = [];
  if (options.ask || options.plumbing) {
    const id = randomUUID();
    for (const [index, prompt] of plan.ask(about.ids).entries())
      conversation.push(
        await converse(
          { ...asks, tools: [...asks.tool.tools, ALLOWED], shown },
          options.plumbing ? "不要使用工具，只回答 OK。" : prompt,
          { id, resume: index > 0 },
        ),
      );
  }
  const choice = two
    ? await choose(plan, places, imports, exchange).catch((error) => ({ broke: String(error) }))
    : undefined;
  console.log(
    `${label}: ${checked ? (checked.pass ? "通過" : checked.wrong.join("；")) : "只核對資料"} ${JSON.stringify(after)} ${seconds} s${noise.seconds ? `, ${noise.count} in ${noise.seconds} s` : ""}${conversation.map((one) => `, asked ${one.seconds} s, exit ${one.exit}, ${one.servers}`).join("")}`,
  );
  for (const [side, { saidDifferent, found }] of Object.entries(choice?.broke ? {} : (choice ?? {})))
    console.log(`${label} ${side}: 匯入說兩邊不同 ${saidDifferent}；選了另一邊之後 ${JSON.stringify(found)}`);
  if (choice?.broke) console.log(`${label}: ${choice.broke}`);
  const records = Object.entries(about.records)
    .filter(([id]) => !/^n\d+$/.test(id))
    .map(([id, record]) => ({ name: id, id: about.ids[id], ...record, closes: record.closes?.of }));
  const report = {
    answers: places.east.tool.answers?.(),
    case: name,
    round: number,
    seconds,
    noise,
    installed: asks.installed,
    stored: after,
    imports,
    checked,
    choice,
    records,
    conversation,
  };
  return JSON.parse(shown(JSON.stringify(report)));
}

/** Removes everything the server kept. It is the experiment's own server, and it says so by holding nothing else. */
function emptyLoom() {
  const compose = (...args) =>
    execFileSync("docker", ["compose", "--project-directory", resolve(options.loom), ...args], { stdio: "ignore" });
  compose("down", "-v");
  compose("up", "-d", "--wait");
}

const chosen = (name, all) => (options[name] ? String(options[name]).split(",") : all);
const rounds = chosen("case", Object.keys(cases)).flatMap((name) => {
  const numbers = group.checks || !formal ? cases[name].map((_, index) => index + 1) : FEWER[name];
  return chosen("round", numbers.map(String)).map((number) => [name, Number(number), cases[name][number - 1]]);
});
mkdirSync(root, { recursive: true });
const results = [];
async function drain(queue, workers) {
  const go = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [index, [name, number, plan]] = next;
      results[index] = await round(name, number, plan).catch((error) => {
        console.log(`${name}-${number}: ${error.stack}`);
        return { case: name, round: number, broke: hide(String(error), { demo: root }) };
      });
    }
  };
  await Promise.all(Array.from({ length: workers }, go));
}
// The case that measures how long saving takes comes last, one round at a time and with nothing beside it.
const timed = ([, [name]]) => name === "R3";
const every = [...rounds.entries()];
await drain(
  every.filter((one) => !timed(one)),
  group.alone ? 1 : Number(options.parallel ?? 4),
);
await drain(every.filter(timed), 1);
const report = {
  ...{
    group: options.group,
    words: options.words,
    asked: Boolean(options.ask),
    date: new Date().toISOString().slice(0, 10),
  },
  ...{ node: process.version, claudeCode: execFileSync("claude", ["--version"], { encoding: "utf8" }).trim() },
  rounds: results,
};
writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
console.log(target);
// A round that broke leaves its servers running, and they would keep this program open.
process.exit();
