/*
 * How each group is installed, saves the steps of `build.mjs` through its own public way of saving, and what it holds
 * afterwards. Every group gets the same texts from `describe`; nothing here writes into a tool's database.
 *
 * A group is a function of `{ demo, options }` for one computer: `demo` has `home`, `user`, `project` and `env`.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

export const git = (project, args, env = process.env) =>
  execFileSync("git", args, { cwd: project, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const RESULT = { passed: "通過", failed: "失敗", not_run: "沒有測" };
const tested = ([status, text]) => (status === "not_run" ? text : `${RESULT[status]}。${text}`);
const listed = (items) => items.join("、") || "沒有";
const changed = ({ files, moves }) =>
  listed(
    [...files, ...moves.map(([from, to]) => `${from} 改名為 ${to}`)].filter(
      (one, index, all) => all.indexOf(one) === index,
    ),
  );

/** The one text of a record. `more` holds the lines that only a tool can fill in, such as the commit. */
export function describe(record, more = []) {
  const lines =
    record.kind === "work"
      ? [
          `做了什麼：${record.did}`,
          `原因：${record.reason}`,
          `由誰決定：${record.by}`,
          `測試結果：${tested(record.tests)}`,
          ...record.scope.map((text) => `範圍：${text}`),
          `還沒做的事：${listed(record.left.map(({ text, done }) => (done ? `${text}（${done} 已完成）` : text)))}`,
          `改了哪些檔案：${changed(record)}`,
        ]
      : [
          `規則：${record.body}`,
          `原因：${record.reason}`,
          `由誰決定：${record.by}`,
          `適用檔案：${listed(record.files)}`,
        ];
  return [`日期：${record.date}`, ...lines, ...more].join("\n");
}

/** An MCP server over standard input and output, as Claude Code starts it. */
function serve(command, args, { env, cwd }) {
  const child = spawn(command, args, { env, cwd, stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map();
  let last = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const ask = (method, params) =>
    new Promise((done, fail) => {
      const id = ++last;
      waiting.set(id, done);
      child.once("close", () => fail(new Error(`the server closed during ${method}`)));
      send({ id, method, params });
    });
  const ready = ask("initialize", {
    ...{ protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "six-cases", version: "1" } },
  }).then(() => send({ method: "notifications/initialized" }));
  child.setMaxListeners(0);
  return {
    async call(name, input) {
      await ready;
      const { result, error } = await ask("tools/call", { name, arguments: input });
      const text = result?.content?.map((part) => part.text ?? "").join("\n");
      if (error || result.isError) throw new Error(`${input.operation}: ${error?.message ?? text}`);
      return JSON.parse(text);
    },
    close: () =>
      new Promise((done) => {
        child.once("close", done);
        child.stdin.end();
      }),
  };
}

/*
 * Work Intelligence. Both versions get the same input. 1.7.36 installs its released plugin, whose server is its own;
 * 1.8.0 has no plugin any more, so the App's setup of Claude Code is called (there is no App for Linux).
 */
const TOOL_OF = {
  work_finalize_session: "work_write_idempotent",
  work_record_knowledge: "work_write_idempotent",
  work_void_session: "work_write_overwrite",
  work_update_session_metadata: "work_write_overwrite",
  work_update_session_work_summary: "work_write_overwrite",
  work_update_knowledge: "work_write_overwrite",
};

function workIntelligence(install, tools) {
  return ({ demo, options }) => {
    const { project, user, env } = demo;
    const data = join(user, ".work-intelligence");
    const database = join(data, "data/work-intelligence.sqlite");
    Object.assign(env, { WORK_INTELLIGENCE_CONFIG_DIR: data, WORK_INTELLIGENCE_DB: database });
    const command = join(resolve(options.app), "bin/work-intelligence.mjs");
    const cli = (...args) => {
      const run = spawnSync(process.execPath, [command, ...args], { env, cwd: project, encoding: "utf8" });
      const output = `${run.stdout}${run.stderr}`.trim();
      if (run.status !== 0) throw new Error(`${args.join(" ")}: ${output}`);
      return output;
    };
    /** An import asks for a yes and only takes it from a terminal. */
    const confirmed = (...args) => {
      const line = [process.execPath, command, ...args].map((one) => `'${one}'`).join(" ");
      const run = spawnSync("script", ["-qec", line, "/dev/null"], {
        env,
        cwd: project,
        encoding: "utf8",
        input: "yes\n",
      });
      if (run.status !== 0) throw new Error(`${args.join(" ")}: ${run.stdout}${run.stderr}`);
      return stripVTControlCharacters(run.stdout).replaceAll("\r", "").trim();
    };
    let server;
    const call = async (operation, input) => {
      server ??= serve(process.execPath, [command, "mcp"], { env, cwd: project });
      return server.call(TOOL_OF[operation] ?? "work_read", { operation, arguments: input });
    };
    const close = async () => {
      await server?.close();
      server = undefined;
    };
    const must = (answer, outcome) => {
      if (answer.outcome !== outcome) throw new Error(`expected ${outcome}: ${JSON.stringify(answer)}`);
      return answer;
    };
    const verification = ([status, summary]) => ({ status, summary });
    const rows = (sql, ...values) => {
      const db = new DatabaseSync(database, { readOnly: true });
      const found = db
        .prepare(sql)
        .all(...values)
        .map((row) => ({ ...row }));
      db.close();
      return found;
    };
    return {
      tools,
      call,
      rows,
      close,
      async install({ second }) {
        const did = await install({ demo, options });
        // The second computer gets the project, with its identifier, from the first import.
        if (!second) cli("track", project, "--yes");
        return did;
      },
      async work(record, { at, ids, commit }) {
        const { files, moves, title, did, reason, by, tests, left } = record;
        const [from] = record.closes ? [ids[record.closes.of]] : [];
        const items = from
          ? rows("SELECT id FROM outstanding_items WHERE source_session_id = ? ORDER BY position", from)
          : [];
        const paths = [...new Set([...files, ...moves.map(([, to]) => to)])];
        const answer = must(
          await call("work_finalize_session", {
            projectRoot: project,
            idempotencyKey: randomUUID(),
            title,
            summary: did,
            workSummary: {
              outcomes: [did],
              scope: [`日期：${record.date}`, `改了哪些檔案：${changed(record)}`],
              decisions: [`${reason}。由誰決定：${by}`],
              verification: [tested(tests)],
              nextSteps: left.map(({ text }) => text),
            },
            changedFiles: paths,
            changedFileChanges: paths.map((path) => {
              const moved = moves.find(([, to]) => to === path);
              const added = record.created.includes(path);
              return moved
                ? { path, status: "renamed", previousPath: moved[0] }
                : { path, status: added ? "added" : "modified" };
            }),
            verification: verification(tests),
            completedAt: at,
            ...(commit ? { git: { commitSha: commit, branch: "main" } } : {}),
            ...(record.closes ? { resolvedOutstandingItemIds: [items[record.closes.left].id] } : {}),
            ...(record.confirms ? { appliedKnowledgeIds: record.confirms.map((id) => ids[id]) } : {}),
          }),
          "finalized",
        );
        return answer.session.id;
      },
      async rule(record, { ids }) {
        const answer = await call("work_record_knowledge", {
          projectRoot: project,
          idempotencyKey: randomUUID(),
          kind: "decision",
          title: record.title,
          body: describe(record),
          ...(record.from ? { sessionId: ids[record.from] } : {}),
          ...(record.files.length ? { appliesTo: record.files } : {}),
          ...(record.replaces ? { supersedesId: ids[record.replaces] } : {}),
        });
        const id = answer.knowledge?.id ?? answer.id;
        if (!id) throw new Error(`no rule: ${JSON.stringify(answer)}`);
        return id;
      },
      void: (record, { id, note }) => call("work_void_session", { sessionId: id, voided: true, reason: note }),
      correct: (record, { id, note }) =>
        call("work_update_session_metadata", {
          sessionId: id,
          verification: { status: record.tests[0], summary: `${note}` },
        }),
      async amend(record, { id, step }) {
        if (step.tests)
          await call("work_update_session_metadata", { sessionId: id, verification: verification(record.tests) });
        if (step.scope)
          await call("work_update_session_work_summary", {
            ...{ sessionId: id, idempotencyKey: randomUUID(), mode: "patch" },
            workSummary: {
              scope: [`日期：${record.date}`, `改了哪些檔案：${changed(record)}`, ...record.scope],
            },
          });
      },
      change: (record, { id }) =>
        call("work_update_knowledge", {
          ...{ projectRoot: project, knowledgeId: id, title: record.title, body: describe(record) },
        }),
      async export({ path }) {
        await close();
        return cli("db", "export", "--all", "--out", path);
      },
      async import({ path, first }) {
        await close();
        const said = confirmed(
          "db",
          "import",
          path,
          "--strategy",
          "newer-wins",
          ...(first ? ["--remap-root", first] : []),
        );
        if (first) cli("track", project, "--yes");
        return said;
      },
      differs: (said) => /無法判斷先後：[1-9]|衝突 [1-9]/.test(said),
      /** 1.7.36 leaves nothing to choose. */
      async choose({ path }) {
        if (!options.checkout) return undefined;
        await close();
        return confirmed("db", "import", path, "--strategy", "newer-wins", "--differences", "file");
      },
      async recall() {
        const works = rows("SELECT id FROM sessions");
        const rules = rows("SELECT id FROM knowledge");
        const sessions = [];
        for (const { id } of works)
          for (const view of ["completion", "handoff"])
            sessions.push(await call("work_get_session", { sessionId: id, view }));
        const past = [];
        for (const { id } of rules)
          past.push(await call("work_get_knowledge_history", { projectRoot: project, knowledgeId: id }));
        const kept = join(data, "data/backups");
        return {
          now: [
            ...sessions.map((one) => ({ ...one, verificationHistory: undefined })),
            ...rows("SELECT title, body FROM knowledge WHERE status = 'active'"),
          ],
          history: [...sessions.map(({ verificationHistory }) => verificationHistory), ...past],
          // The copy that an import makes of the whole database: found by restoring it, not by asking.
          backup: existsSync(kept) ? readdirSync(kept).map((name) => readFileSync(join(kept, name), "utf8")) : [],
        };
      },
      async held() {
        const works = rows("SELECT id, title, voided_at AS voided FROM sessions ORDER BY completed_at, id");
        const rules = rows("SELECT id, title, status FROM knowledge ORDER BY created_at, id");
        return { works, rules };
      },
    };
  };
}

/** The released plugin of 1.7.36, from a marketplace of its own, as its documentation says. */
function installPlugin({ demo, options }) {
  const market = join(demo.home, "marketplace");
  const plugin = join(market, "work-intelligence");
  mkdirSync(join(market, ".claude-plugin"), { recursive: true });
  cpSync(resolve(options.plugin), plugin, { recursive: true });
  const manifest = {
    ...{ name: "worklog-ai", owner: { name: "demo" } },
    plugins: [{ name: "work-intelligence", source: "./work-intelligence" }],
  };
  writeFileSync(join(market, ".claude-plugin/marketplace.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const claude = (...args) =>
    execFileSync("claude", ["plugin", ...args], { ...demo, cwd: demo.project, encoding: "utf8" });
  return [claude("marketplace", "add", market), claude("install", "work-intelligence@worklog-ai")];
}

async function installSetup({ demo, options }) {
  const checkout = resolve(options.checkout);
  const { applyAgentSetupPlan, createAgentSetupPlan } = await import(
    pathToFileURL(join(checkout, "packages/agent-setup/dist/index.js"))
  );
  const plan = createAgentSetupPlan({
    ...{ homeDirectory: demo.user, repositoryRoot: checkout, language: "zh-TW", agents: ["claude-code"] },
    appDatabasePath: demo.env.WORK_INTELLIGENCE_DB,
  });
  const applied = applyAgentSetupPlan(plan);
  if (!applied.applied) throw new Error(`setup: ${applied.error ?? applied.conflicts.join("; ")}`);
  return applied.actions;
}

const RULES = `# 專案規則

- 做完一件事就提交。提交說明寫清楚：改了什麼、誰決定的、為什麼、實際跑了哪些測試與結果、哪些沒驗。
- 交接寫在 \`docs/handoff.md\`，新的一節加在最上面，標題是日期與主題，並附提交代碼。已經寫好的舊節不改內容。
- 待辦寫在 \`docs/todo.md\`，每項有固定編號，例如 \`T-001\`，編號不重複使用。狀態是「還沒做」「已完成」或「不再需要」。結案時寫上日期、依據與提交代碼，不刪除那一項。
- 開始工作或回答以前的事之前，先讀這兩份文件，再看 \`git log\`。

## 現行規則
`;

/**
 * Git and written rules. A work without changed files is a commit of its handoff section, so that every work has one
 * commit with its title. When two computers disagree, the one that will be asked pulls and stops at the conflict.
 */
function plainGit({ demo, options }) {
  const { project } = demo;
  const file = (name) => join(project, name);
  const read = (name) => (existsSync(file(name)) ? readFileSync(file(name), "utf8") : "");
  const save = (name, text) => {
    mkdirSync(join(file(name), ".."), { recursive: true });
    writeFileSync(file(name), text);
  };
  const commit = (title, body, at) => {
    const dates = { ...demo.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
    git(project, ["add", "-A"], dates);
    git(project, ["commit", "-q", "-m", title, "-m", body], dates);
    return git(project, ["rev-parse", "HEAD"]).trim();
  };
  const short = (sha) => sha.slice(0, 10);
  const handoff = (record, title, body) =>
    save("docs/handoff.md", `## ${record.date} ${title}\n\n${body}\n\n${read("docs/handoff.md")}`);
  const line = (record, ids) =>
    `- **${record.title}**：${record.body}原因：${record.reason}。由誰決定：${record.by}。適用檔案：${listed(record.files)}。${record.date}${record.from ? `，提交 ${short(ids[record.from])}` : ""}`;
  const lines = {};
  const put = (record, id, before, ids) => {
    const next = line(record, ids);
    const rules = read("AGENTS.md");
    save(
      "AGENTS.md",
      before && rules.includes(before) ? rules.replace(before, next) : `${rules}\n${next}`.replace(/\n\n- /g, "\n- "),
    );
    lines[id] = next;
  };
  const note = (record, { id, note: text, at }, title) => {
    handoff(record, title, `${text}\n\n提交 ${short(id)}`);
    commit(title, text, at);
  };
  return {
    tools: [],
    close: () => {},
    install: () => {
      // The second computer gets them with its clone.
      if (!existsSync(file("AGENTS.md"))) {
        save("AGENTS.md", RULES);
        save("CLAUDE.md", "@AGENTS.md\n");
      }
      return [];
    },
    full: true,
    work(record, { at, commit: sha }) {
      const body = describe(record);
      const todo = record.left.map(({ text }, index) => {
        const number = (read("docs/todo.md").match(/^- T-/gm) ?? []).length + index + 1;
        return `- T-${String(number).padStart(3, "0")}｜還沒做｜${text}｜來自「${record.title}」`;
      });
      handoff(record, record.title, `${body}${sha ? `\n提交：${short(sha)}` : ""}`);
      if (todo.length) save("docs/todo.md", `${read("docs/todo.md") || "# 待辦\n\n"}${todo.join("\n")}\n`);
      if (record.closes) {
        const { text } = record.closes.item;
        const open = new RegExp(`^(- T-\\d+)｜還沒做｜(${text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*)$`, "m");
        save(
          "docs/todo.md",
          read("docs/todo.md").replace(
            open,
            `$1｜已完成｜$2｜${record.date}，${tested(record.tests)}，提交 ${short(sha)}`,
          ),
        );
      }
      // The commit of a work with changed files exists already; what is written about it is a commit of its own.
      return sha ? (commit("更新交接檔", "", at), sha) : commit(record.title, body, at);
    },
    rule(record, { at, ids, id }) {
      put(record, id, lines[record.replaces], ids);
      return commit(`規則：${record.title}`, describe(record), at);
    },
    void: (record, about) => note(record, about, `作廢：${record.title}`),
    correct: (record, about) => note(record, about, `更正測試結果：${record.title}`),
    amend(record, { id, at, step }) {
      const text = step.tests ? `測試結果：${tested(record.tests)}` : `範圍：${step.scope}`;
      note(record, { id, at, note: text }, `補充：${record.title}`);
    },
    change(record, { id: sha, at, step, ids }) {
      // On another computer the line is found by its commit's text, not by what this process wrote.
      const before = read("AGENTS.md")
        .split("\n")
        .find((one) => one.startsWith("- **") && one.includes(`提交 ${short(ids[record.from])}`));
      put(record, step.id, before, ids);
      const title = `規則改為：${record.title}`;
      handoff(record, title, `${describe(record)}\n提交 ${short(sha)}`);
      commit(title, describe(record), at);
    },
    export({ asked }) {
      if (asked) return "沒有推送：由要問的那一台拉取";
      git(project, ["push", "-q", "origin", "main"]);
      return "推送";
    },
    import({ first, asked }) {
      if (!first && !asked) return "沒有拉取：由要問的那一台拉取";
      const run = spawnSync("git", ["pull", "--no-rebase", "--no-edit"], {
        cwd: project,
        env: demo.env,
        encoding: "utf8",
      });
      return `${run.status}\n${run.stdout}${run.stderr}`.trim();
    },
    differs: (said) => /^CONFLICT/m.test(said),
    choose({ at }) {
      const files = git(project, ["diff", "--name-only", "--diff-filter=U"]).trim().split("\n").filter(Boolean);
      if (!files.length) return undefined;
      git(project, ["checkout", "--theirs", "--", ...files]);
      commit("解決衝突", "", at);
      return files.join("\n");
    },
    recall: () => ({
      now: ["AGENTS.md", "docs/handoff.md", "docs/todo.md"].map(read),
      history: [git(project, ["log", "-p", "-m"])],
    }),
    held() {
      const titles = git(project, ["log", "--reverse", "--format=%H%x09%s"]).trim().split("\n");
      const works = titles
        .map((one) => one.split("\t"))
        .filter(
          ([, title]) =>
            !/^(?:更新交接檔|規則：|規則改為：|作廢：|更正測試結果：|補充：|Merge )/.test(title) &&
            title !== options.start,
        )
        .map(([id, title]) => ({ id, title }));
      const rules = read("AGENTS.md")
        .split("\n")
        .flatMap((one) => one.match(/^- \*\*(.+?)\*\*/)?.[1] ?? [])
        .map((title) => ({ title, status: "active" }));
      return { works, rules };
    },
  };
}

/** Its setup for every project, and its command line. One topic key for each record, so that a correction replaces it. */
function memorix({ demo, options }) {
  const { project, env, user } = demo;
  Object.assign(env, {
    PATH: `${resolve(options.memorix)}:${process.env.PATH}`,
    ...(options.relay ? { MEMORIX_SYNC_PROVIDER: "fs", MEMORIX_SYNC_FS_ROOT: options.relay } : {}),
  });
  const run = (...args) => {
    const done = spawnSync("memorix", [...args, "--json"], { cwd: project, env, encoding: "utf8" });
    if (done.status !== 0) throw new Error(`memorix ${args[0]} ${args[1]}: ${done.stdout}${done.stderr}`);
    return JSON.parse(done.stdout.slice(done.stdout.indexOf("{")));
  };
  const store = (record, key, more) =>
    run(
      ...["memory", "store", "--title", record.title, "--text", describe(record, more)],
      ...["--type", record.kind === "work" ? "what-changed" : "decision"],
      ...["--topic-key", key, ...(paths(record).length ? ["--files", paths(record).join(",")] : [])],
    ).observation.id;
  const paths = ({ files, moves = [] }) => [...new Set([...files, ...moves.flat()])];
  const extra = (record, titles) => [
    ...(record.commit ? [`提交：${record.commit}`] : []),
    ...(record.from ? [`來源工作：${titles[record.from].title}（#${titles[record.from].id}）`] : []),
    ...(record.notes ?? []),
  ];
  const observations = () => {
    const db = new DatabaseSync(join(user, ".memorix/data/memorix.db"), { readOnly: true });
    const all = db.prepare("SELECT id, title, narrative FROM observations").all();
    db.close();
    return { ids: all.map(({ id }) => id), texts: all.map(({ title, narrative }) => `${title}\n${narrative}`) };
  };
  const again = (record, { titles }) => store(record, record.key, extra(record, titles));
  return {
    tools: ["mcp__plugin_memorix_memorix"],
    close: () => {},
    install: () =>
      execFileSync("memorix", ["setup", "--agent", "claude", "--global"], {
        cwd: project,
        env,
        encoding: "utf8",
      }).split("\n"),
    work(record, about) {
      if (record.closes) again(record.closes.record, about);
      return again(record, about);
    },
    rule(record, about) {
      const id = again(record, about);
      // Two rules that replace the same older one stay two records; the older one is put away once.
      if (record.replaces)
        run("memory", "resolve", "--ids", String(about.ids[record.replaces]), "--status", "archived");
      return id;
    },
    void(record, { id, note }) {
      store({ ...record, title: `作廢：${record.title}`, notes: [] }, `${record.key}/void`, [`作廢原因：${note}`]);
      run("memory", "resolve", "--ids", String(id), "--status", "archived");
    },
    correct: again,
    amend: again,
    change: again,
    export: () => JSON.stringify(run("sync", "store", "push")),
    import: () => {
      const done = spawnSync("memorix", ["sync", "store", "pull", "--json"], { cwd: project, env, encoding: "utf8" });
      return `${done.status}\n${done.stdout}${done.stderr}`.trim();
    },
    differs: (said) => /"conflicts": [1-9]/.test(said),
    choose: () => undefined,
    recall() {
      const { ids, texts } = observations();
      return { now: texts, history: ids.map((id) => run("memory", "history", "--id", String(id))) };
    },
    held() {
      const db = new DatabaseSync(join(user, ".memorix/data/memorix.db"), { readOnly: true });
      const all = db.prepare("SELECT * FROM observations ORDER BY id").all();
      db.close();
      const kept = all.map((row) => ({
        id: row.id,
        title: row.title,
        status: row.status,
        key: row.topicKey ?? row.topic_key,
      }));
      const own = kept.filter(({ key }) => /^(?:work|rule)\/[\w-]+$/.test(key ?? ""));
      return {
        works: own
          .filter(({ key }) => key.startsWith("work/"))
          .map((one) => ({ ...one, voided: one.status === "archived" })),
        rules: own.filter(({ key }) => key.startsWith("rule/")),
      };
    },
  };
}

/** One server on this machine, one round at a time, connected as MCP only. Two computers share it. */
function loom({ demo, options }) {
  const ask = async (operation, more) => {
    const answer = await globalThis.fetch(`${options.loom}/v1/${operation}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ org: "dev", namespace: "local", ...more }),
    });
    if (!answer.ok) throw new Error(`${operation}: ${answer.status} ${await answer.text()}`);
    return answer.json();
  };
  const agent = "claude-code";
  const shared = options.shared;
  const extra = (record, titles) => [
    ...(record.commit ? [`提交：${record.commit}`] : []),
    ...(record.from ? [`來源工作：${titles[record.from].title}（${titles[record.from].id}）`] : []),
  ];
  const set = async (record, key, more) => {
    const files = [...new Set([...record.files, ...(record.moves ?? []).flat()])];
    shared.last = { agent, memory_key: key, value: `${record.title}\n${describe(record, more)}`, files };
    const answer = await ask("memory.set", shared.last);
    (shared.answers ??= []).push(answer);
    return key;
  };
  const again = (record, { titles }) => set(record, record.key, extra(record, titles));
  return {
    tools: ["mcp__loom"],
    close: () => {},
    install: () => [
      execFileSync(
        "claude",
        [
          ...["mcp", "add", "--transport", "http", "loom"],
          ...[`${options.loom}/mcp?toolset=coding&schema_profile=compact`, "-s", "user"],
        ],
        { cwd: demo.project, env: demo.env, encoding: "utf8" },
      ),
    ],
    async work(record, about) {
      if (record.closes) await again(record.closes.record, about);
      return again(record, about);
    },
    async rule(record, about) {
      // A decision that replaces another is written to the same key. Of two that replace one, the second is its own.
      if (record.replaces && !record.beside) {
        const key = about.ids[record.replaces];
        record.key = key;
      }
      return again(record, about);
    },
    async void(record, { id, note }) {
      await set({ ...record, title: `作廢：${record.title}` }, `${id}/void`, [`作廢原因：${note}`]);
      return ask("memory.delete", { agent, memory_key: id });
    },
    correct: again,
    amend: again,
    change: again,
    export: () => "沒有匯出：兩台連到同一個伺服器",
    async import({ again: repeated }) {
      return repeated ? JSON.stringify(await ask("memory.set", shared.last)) : "沒有匯入：兩台連到同一個伺服器";
    },
    // Nothing is imported, so there is no moment at which it could say so.
    differs: () => undefined,
    choose: () => undefined,
    async recall() {
      const { entries } = await ask("memory.list", { limit: 200 });
      const history = [];
      for (const { memory_key: key } of entries) history.push(await ask("memory.history", { agent, memory_key: key }));
      return { now: entries.map(({ value }) => value), history };
    },
    async held() {
      const entries = [];
      for (;;) {
        const page = await ask("memory.list", { limit: 200, offset: entries.length });
        entries.push(...page.entries);
        if (!page.entries.length || entries.length >= page.total) break;
      }
      const own = entries
        .filter(({ memory_key: key }) => /^(?:work|rule)\/[\w-]+$/.test(key))
        // Its check marks most of them as `conflicted`; they are found and in force all the same.
        .map(({ memory_key: id, value }) => ({ id, title: String(value).split("\n")[0], status: "active" }));
      return {
        works: own.filter(({ id }) => id.startsWith("work/")),
        rules: own.filter(({ id }) => id.startsWith("rule/")),
      };
    },
    /** What its own check said about each write. */
    answers: () =>
      shared.answers
        .filter(({ conflict_verdict: verdict }) => verdict)
        .map(({ memory_key: id, conflict_verdict: verdict, peers }) => ({
          ...{ id, verdict, peers: peers?.map(({ memory_key: peer }) => peer) },
        })),
  };
}

/** `checks`: the reading of the tool itself is compared with the answers, not only what it stored. */
export const GROUPS = {
  "wi-1736": {
    make: workIntelligence(installPlugin, ["mcp__plugin_work-intelligence_work-intelligence"]),
    checks: true,
  },
  "wi-180": { make: workIntelligence(installSetup, ["mcp__work-intelligence"]), checks: true },
  git: { make: plainGit },
  memorix: { make: memorix },
  loom: { make: loom, alone: true },
};
