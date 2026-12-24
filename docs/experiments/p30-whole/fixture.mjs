// A synthetic database of N Sessions written by the start product through its own entry points, then opened by the wired one.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { START, base, wired } from "./copy.mjs";
import { Machine, counters, folder, must, setCounters, tick } from "./machine.mjs";
import { generator } from "./history.mjs";

export const start = await base();
export const whole = await wired();

const CHUNK = 1000;
const SECONDS = 100;

/**
 * One rule per 50 Sessions and one page per 100; three Sessions in ten report, one in ten is voided afterwards. Kept in
 * the temp folder and continued by the next run when it takes longer than one run may.
 */
export function build(count) {
  const kept = join(tmpdir(), `p30-whole-fixture-${START.slice(0, 8)}-${count}`);
  mkdirSync(kept, { recursive: true });
  const [database, notes] = [join(kept, "work.db"), join(kept, "notes.json")];
  let m;
  let state = { done: 0, rules: [], sessions: [], live: [], why: {} };
  if (existsSync(notes)) {
    state = JSON.parse(readFileSync(notes, "utf8"));
    setCounters(state.counters);
    const path = join(folder("fixture"), "work.db");
    copyFileSync(database, path);
    m = Object.assign(new Machine({ storage: start, path }), { projectId: state.projectId, root: state.root });
    mkdirSync(state.root, { recursive: true });
  } else m = new Machine({ storage: start }).addProject();
  const files = Array.from({ length: Math.ceil(count / 25) }, (_, n) => `src/area-${n % 20}/file-${n}.ts`);
  if (state.rules.length === 0) {
    state.rules = Array.from({ length: Math.ceil(count / 50) }, (_, n) => m.rule([files[n % files.length]]));
    state.why = Object.fromEntries(state.rules.map((id) => [id, []]));
  }
  const save = () => {
    m.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    copyFileSync(m.path, database);
    writeFileSync(notes, JSON.stringify({ ...state, projectId: m.projectId, root: m.root, counters: counters() }));
  };
  const began = performance.now();
  while (state.done < count) {
    fill(m, state, files, state.done + CHUNK, count);
    save();
    if (state.done < count && performance.now() - began > SECONDS * 900) {
      console.log(`${state.done} of ${count} Sessions written; run the same command again`);
      process.exit(3);
    }
  }
  return Object.assign(m, { ...state, files });
}

function fill(m, state, files, end, count) {
  const { rules, sessions, live, why } = state;
  const random = generator(state.done + 1);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const report = (sessionId, rule, kind) =>
    must(m.store.updateSessionMetadata({ sessionId, [`${kind}KnowledgeIds`]: [rule] }), "updated");
  for (; state.done < end; state.done += 1) {
    const n = state.done;
    const at = tick();
    const says = random() < 0.3 ? [pick(rules), random() < 0.8 ? "applied" : "contradicted"] : undefined;
    const result = m.store.finalizeSession({
      projectRoot: m.root,
      idempotencyKey: `fixture-${n}`,
      title: `Fictional work ${n}`,
      summary: "Fictional work.",
      completedAt: at,
      startedAt: new Date(Date.parse(at) - Math.floor(random() * 240) * 60_000 - 1).toISOString(),
      changedFiles: [pick(files), pick(files)],
      verification: { status: random() < 0.9 ? "passed" : "failed" },
      ...(says ? { [`${says[1]}KnowledgeIds`]: [says[0]] } : {}),
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: random() < 0.1 ? [`Item ${n}`] : [] },
    });
    const id = must(result, "finalized").session.id;
    sessions.push(id);
    const chance = random();
    if (says && chance < 0.05) {
      // The Session corrects itself: both reports are live today.
      tick();
      report(id, says[0], says[1] === "applied" ? "contradicted" : "applied");
      why[says[0]].push("corrected");
    } else if (chance > 0.9) {
      tick();
      must(m.store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional." }), "session_void_updated");
      if (says) why[says[0]].push("voided");
    }
    if (!(chance > 0.9)) live.push(id);
    if (random() < 0.02) {
      tick();
      must(m.store.updateKnowledge({ projectRoot: m.root, knowledgeId: pick(rules), confirm: true }), "knowledge_updated");
    }
    // Every save compares all pages with what arrived: the pages come near the end, with a twentieth arriving after them.
    if (n + 1 === Math.floor(count * 0.95))
      for (let page = 99; page < count; page += 100) m.writePage([...new Set([pick(live), pick(live)])], `page-${page}`);
  }
}

/** The same database in a file of its own, opened by either product. */
export function fork(m, storage) {
  const path = join(folder("fork"), "work.db");
  m.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  copyFileSync(m.path, path);
  const other = new Machine({ storage, path });
  return Object.assign(other, { root: m.root, projectId: m.projectId, rules: m.rules, sessions: m.sessions, files: m.files });
}

// node fixture.mjs <count>: only the database; repeated until it exits 0.
if (import.meta.main) build(Number(process.argv[2]));
