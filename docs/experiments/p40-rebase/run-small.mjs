// 小範圍窮舉：兩台、每一步是下面字母表的一個字母，走完深度以內的每一段歷史；每個節點查一次，最深的再互匯到不動、比較兩台。
// node run-small.mjs <字母表> <深度> [第幾份 共幾份]。沒給份數就自己分成 4 個行程。
import { performance } from "node:perf_hooks";
import { spawn } from "node:child_process";
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const [name = "answers", deep = "3", part, parts] = process.argv.slice(2);
const depth = Number(deep);
const { whole } = await import("./lab.mjs");
for (const each of (process.env.WHOLE_WRONG ?? "").split(";").filter(Boolean)) whole.wrong.add(each);
for (const each of (process.env.WHOLE_OFF ?? "").split(";").filter(Boolean)) whole.off.add(each);
const { expect, finalize, knowledge, seed } = await import("./operations.mjs");
const { clock, World } = await import("./world.mjs");
const P = (w) => w.roots.P;
const note = (m, key) =>
  m.store.db
    .prepare(
      "SELECT id, CASE WHEN status_overridden THEN 'active' ELSE status END AS status FROM knowledge WHERE idempotency_key = ?",
    )
    .get(key);
const flip = (at, key) => (w) => {
  const m = w.machines[at];
  const row = note(m, key);
  w.edit(m, (s) =>
    s.updateKnowledge({
      projectRoot: P(w),
      knowledgeId: row.id,
      status: row.status === "active" ? "archived" : "active",
    }),
  );
};
const send = (from, to, more) => (w) => w.import(w.machines[to], w.export(w.machines[from], more));
const title = (at, key) => (w, n) => {
  const m = w.machines[at];
  const row = m.store.db.prepare("SELECT id FROM sessions WHERE idempotency_key = ?").get(key);
  return row ? w.edit(m, (s) => s.updateSessionTitle({ sessionId: row.id, title: `Title ${n}` })) : "nothing";
};
const ALPHABETS = {
  // 一筆舊版與一筆取代它的新版：旗標、回答、版本、再確認。
  answers: {
    prepare(w) {
      const old = note(w.machines[0], "P-note-1").id;
      w.edit(w.machines[0], (s) => knowledge(s, P(w), "next", { supersedesId: old }));
    },
    letters: {
      "A±N": flip(0, "next"),
      "B±N": flip(1, "next"),
      "A±O": flip(0, "P-note-1"),
      "B±O": flip(1, "P-note-1"),
      "A confirms": (w) =>
        w.edit(w.machines[0], (s) =>
          s.updateKnowledge({ projectRoot: P(w), knowledgeId: note(w.machines[0], "next").id, confirm: true }),
        ),
      "B contradicts": (w, n) =>
        w.edit(w.machines[1], (s) =>
          finalize(s, P(w), `c${n}`, { contradictedKnowledgeIds: [note(w.machines[1], "next").id] }),
        ),
      "A>B": send(0, 1),
      "B>A": send(1, 0),
    },
  },
  // 一個專案的刪除與取回、還原、舊檔、標題。
  deletions: {
    prepare(w) {
      w.first = w.export(w.machines[0]);
      w.backup(w.machines[0]);
    },
    letters: {
      "A edits": title(0, "Q-session-1"),
      "B edits": title(1, "Q-session-1"),
      "A deletes Q": (w) => {
        const q = w.project(w.machines[0], "Q");
        return q
          ? w.edit(w.machines[0], (s) => s.deleteProject(q.id, q.name), { deletes: `project ${q.id}` })
          : "nothing";
      },
      "A takes Q back": (w) => {
        if (w.project(w.machines[0], "Q")) return "nothing";
        w.takeBack(
          w.machines[0],
          w.first,
          w.first.bundle.tables.projects.find(({ name: each }) => each === "Fictional Q").id,
        );
      },
      "A restores": (w) => w.restore(w.machines[0], w.machines[0].backups[0]),
      "A>B": send(0, 1),
      "B>A": send(1, 0),
      "B(1.7)>A": send(1, 0, { legacy: true }),
    },
  },
};
if (part === undefined) {
  const started = performance.now();
  const out = await Promise.all(
    [0, 1, 2, 3].map(
      (index) =>
        new Promise((resolve, reject) => {
          const child = spawn(process.execPath, [fileURLToPath(import.meta.url), name, deep, String(index), "4"], {
            stdio: ["ignore", "pipe", "inherit"],
          });
          let text = "";
          child.stdout.on("data", (chunk) => (text += chunk));
          child.on("close", (code) =>
            code === 0 ? resolve(JSON.parse(text)) : reject(new Error(`part ${index}: ${code}`)),
          );
        }),
    ),
  );
  report(out, ((performance.now() - started) / 1000).toFixed(0));
} else {
  const { prepare, letters } = ALPHABETS[name];
  const w = new World("small", 2);
  const [a, b] = w.machines;
  seed(w);
  w.import(b, w.export(a));
  for (const label of ["P", "Q"]) b.store.updateProject(w.project(b, label).id, { status: "tracked" });
  prepare(w);
  w.import(b, w.export(a));
  const save = (level) =>
    w.machines.map((m) => {
      m.store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      copyFileSync(m.file, `${m.file}.level${level}`);
      return { rows: new Map(m.truth.rows), reports: new Map(m.truth.reports), gone: new Map(m.truth.gone) };
    });
  const load = (level, kept) =>
    w.machines.forEach((m, i) => {
      m.store.close();
      copyFileSync(`${m.file}.level${level}`, m.file);
      w.open(m);
      m.truth = { rows: new Map(kept[i].rows), reports: new Map(kept[i].reports), gone: new Map(kept[i].gone) };
    });
  const result = { nodes: 0, leaves: 0, nothing: 0, faults: {} };
  const names = Object.keys(letters);
  const first = (index) => index % Number(parts) === Number(part);
  const walk = (path, level) => {
    const now = clock.now;
    const kept = save(level);
    names.forEach((letter, index) => {
      if (level === 1 && !first(names.indexOf(path[0]) * names.length + index)) return;
      if (level > 0 || names.length > 0) load(level, kept);
      clock.now = now;
      w.faults = new Map();
      w.log = [...path, letter];
      const said = letters[letter](w, level);
      if (level > 0) result.nodes += 1;
      if (said === "nothing") {
        result.nothing += 1;
        return;
      }
      if (level + 1 < depth) walk([...path, letter], level + 1);
      else {
        result.leaves += 1;
        w.compare(w.settle(6));
      }
      for (const [kind, list] of w.faults) {
        const all = (result.faults[kind] ??= { n: 0, example: undefined });
        all.n += 1;
        all.example ??= `${[...path, letter].join("  ")} :: ${list[0].slice(0, 300)}`;
      }
    });
  };
  walk([], 0);
  w.close();
  if (parts) console.log(JSON.stringify(result));
}
function report(out, seconds) {
  const sum = (key) => out.reduce((n, each) => n + each[key], 0);
  console.log(
    `${name}: depth ${depth}, ${Object.keys(ALPHABETS[name].letters).length} letters, ${sum("leaves")} complete histories, ${sum("nothing")} cut where a letter could do nothing, ${seconds} s`,
  );
  const kinds = new Set(out.flatMap(({ faults }) => Object.keys(faults)));
  for (const kind of kinds)
    console.log(
      `BAD ${kind}: ${out.reduce((n, { faults }) => n + (faults[kind]?.n ?? 0), 0)}\n      ${out.find(({ faults }) => faults[kind]).faults[kind].example}`,
    );
  if (kinds.size === 0) console.log("no violation");
  process.exitCode = kinds.size > 0 ? 1 : 0;
}
void expect;
