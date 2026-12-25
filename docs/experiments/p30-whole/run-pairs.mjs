// node run-pairs.mjs [mutant]: two rulings at a time, each pair one short history, on the wired copy and on the start.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { base, wired } from "./copy.mjs";

const minutes = (at, n) => new Date(Date.parse(at) + n * 60_000).toISOString();
const PAIRS = {
  "1 void of one of two contradictions, hidden reminder: comes back once, then stays hidden": (m) => {
    const rule = m.rule();
    const [a] = [say(m, rule, "contradicted"), say(m, rule, "contradicted")];
    m.prefer("knowledge", rule);
    const seen = [shown(m, rule)];
    voided(m, a, true);
    seen.push(shown(m, rule));
    voided(m, a, false);
    return [...seen, shown(m, rule)];
  },
  "2 the only change is a time (a confirmation is voided, the related Sessions stay the same)": (m) => {
    const rule = m.rule();
    const confirms = say(m, rule, "applied", { files: ["docs/other.md"] });
    m.session({ files: ["src/hive/frame.ts"] });
    m.prefer("knowledge", rule);
    const seen = [shown(m, rule)];
    voided(m, confirms, true);
    return [...seen, shown(m, rule)];
  },
  "3 page hidden: a voided source of doubt less, an unknown Session, a related one": (m) => {
    const first = m.session({ files: ["src/hive/frame.ts"] });
    const page = m.writePage([first]);
    m.requestPage();
    const a = m.session({ files: ["src/hive/frame.ts"] });
    m.session({ files: ["src/hive/frame.ts"] });
    m.prefer("knowledge_page", page);
    const at = () => (m.item("knowledge_page", page) ? (m.item("knowledge_page", page).hidden ? "hidden" : "shown") : "none");
    const seen = [at()];
    m.session({ files: null });
    seen.push(at());
    voided(m, a, true);
    seen.push(at());
    m.prefer("knowledge_page", page);
    m.session({ files: ["src/hive/frame.ts"] });
    return [...seen, at()];
  },
  "4 a correction on two computers after the completion time moved: the earliest time joins": (m) => {
    const rule = m.rule();
    const s = say(m, rule, "applied");
    const between = say(m, rule, "applied", { files: ["docs/other.md"] });
    const other = m.copy();
    m.db.prepare("SELECT 1").get();
    // Here the Session is moved after the other confirmation and then corrected; there it is corrected as it was.
    const at = m.db.prepare("SELECT completed_at AS at FROM sessions WHERE id = ?").get(between).at;
    tick();
    const moved = m.store.updateSessionMetadata({ sessionId: s, completedAt: minutes(at, 1) });
    must(moved, "updated");
    report(m, s, rule, "contradicted");
    report(other, s, rule, "contradicted");
    const seen = [review(m, rule), review(other, rule)];
    m.import(other.file());
    other.import(m.file());
    const joined = [...seen, review(m, rule), review(other, rule)];
    other.close();
    return joined;
  },
  "5 opposite corrections on two computers: both withdrawn": (m) => {
    const rule = m.rule();
    const s = m.session();
    const other = m.copy();
    report(m, s, rule, "applied");
    report(other, s, rule, "contradicted");
    report(m, s, rule, "contradicted");
    report(other, s, rule, "applied");
    m.import(other.file());
    other.import(m.file());
    const both = [review(m, rule), review(other, rule), lines(m, rule)];
    other.close();
    return both;
  },
  "6 a Session's report ahead of the clock, the person confirms, then a new contradiction completes between": (m) => {
    const rule = m.rule();
    say(m, rule, "applied", { at: minutes(tick(), 5) });
    confirm(m, rule);
    const seen = [review(m, rule)];
    say(m, rule, "contradicted", {});
    return [...seen, review(m, rule), shown(m, rule)];
  },
  "6b the same after the Session ahead of the clock was voided": (m) => {
    const rule = m.rule();
    const ahead = say(m, rule, "applied", { at: minutes(tick(), 5) });
    voided(m, ahead, true);
    confirm(m, rule);
    say(m, rule, "contradicted", {});
    return [review(m, rule), shown(m, rule)];
  },
  "6c a file from a computer whose clock is a year ahead, then confirmed and contradicted here": (m) => {
    const rule = m.rule();
    const file = m.copy();
    const s = say(file, rule, "applied");
    const bundle = JSON.parse(JSON.stringify(file.file()).replaceAll(file.db.prepare("SELECT completed_at AS at FROM sessions WHERE id = ?").get(s).at, "2031-01-01T00:00:00.000Z"));
    file.close();
    m.import(bundle);
    voided(m, s, true);
    confirm(m, rule);
    tick(600);
    say(m, rule, "contradicted", {});
    return [review(m, rule), shown(m, rule)];
  },
  "6d the same file, its Session never voided": (m) => {
    const rule = m.rule();
    const file = m.copy();
    const s = say(file, rule, "applied");
    const bundle = JSON.parse(JSON.stringify(file.file()).replaceAll(file.db.prepare("SELECT completed_at AS at FROM sessions WHERE id = ?").get(s).at, "2031-01-01T00:00:00.000Z"));
    file.close();
    m.import(bundle);
    confirm(m, rule);
    tick(600);
    say(m, rule, "contradicted", {});
    return [review(m, rule), shown(m, rule)];
  },
  "7 a contradiction completed before the confirmation but reported after it (never seen by the person)": (m) => {
    const rule = m.rule();
    const s = m.session();
    confirm(m, rule);
    report(m, s, rule, "contradicted");
    return [review(m, rule), shown(m, rule)];
  },
  "8 the same, the contradiction arrives from another computer after the confirmation": (m) => {
    const rule = m.rule();
    const other = m.copy();
    say(other, rule, "contradicted");
    confirm(m, rule);
    m.import(other.file());
    other.import(m.file());
    const both = [review(m, rule), review(other, rule)];
    other.close();
    return both;
  },
  "9 the revision a decision was made on, after a report, a void, a restore and a withdrawal": (m) => {
    const rule = m.rule();
    const revision = () => readKnowledgeRevision(m.db, rule);
    const moves = (work) => {
      const before = [revision(), state(m, rule)];
      work();
      return `${before[1] === state(m, rule) ? "same answer" : "new answer"}, ${before[0] === revision() ? "same revision" : "new revision"}`;
    };
    let s;
    return [
      moves(() => (s = say(m, rule, "contradicted"))),
      moves(() => voided(m, s, true)),
      moves(() => voided(m, s, false)),
      moves(() => confirm(m, rule)),
      moves(() => {
        tick();
        const at = m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId: rule, view: "current" }).knowledge.lastConfirmedAt;
        m.store.knowledgeService.withdrawConfirmation(m.projectId, rule, at);
      }),
    ];
  },
  "10 voided on one computer, only linked later on the other": (m) => {
    const [s, to] = [m.session(), m.session()];
    const other = m.copy();
    voided(other, s, true);
    tick();
    must(m.store.linkSessions({ sessionId: s, relatedSessionId: to, relation: "related", linked: true }), "session_link_updated");
    const file = other.file();
    other.import(m.file());
    m.import(file);
    const isVoided = (x) => (x.db.prepare("SELECT voided_at AS at FROM sessions WHERE id = ?").get(s).at ? "voided" : "live");
    const both = [isVoided(m), isVoided(other)];
    other.close();
    return both;
  },
  "10b the same with only a report later on the other": (m) => {
    const rule = m.rule();
    const s = m.session();
    const other = m.copy();
    voided(other, s, true);
    report(m, s, rule, "applied");
    m.import(other.file());
    const is = m.db.prepare("SELECT voided_at AS at FROM sessions WHERE id = ?").get(s).at ? "voided" : "live";
    other.close();
    return [is];
  },
  "20 a page's source changed here, then only linked on the other computer: page and reminder": (m) => {
    const [s, to] = [m.session({ files: ["src/hive/frame.ts"] }), m.session()];
    const page = m.writePage([s]);
    const other = m.copy();
    m.confirmFiles(s, ["src/hive/frame.ts", "docs/other.md"]);
    const says = () => {
      const { reviewSections } = m.readPage().page;
      return `page: ${reviewSections?.length ? "changed" : "as saved"}, reminder: ${m.item("knowledge_page", page) ? "there" : "none"}`;
    };
    const seen = [says()];
    tick();
    must(other.store.linkSessions({ sessionId: to, relatedSessionId: s, relation: "related", linked: true }), "session_link_updated");
    m.import(other.file());
    other.close();
    return [...seen, says()];
  },
  "11 a convention is withdrawn by a contradiction on one computer; the other imports it": (m) => {
    const rule = m.rule();
    tick();
    const marked = m.store.knowledgeService.setConventionMark?.(m.projectId, rule, true);
    m.db.prepare("UPDATE knowledge SET convention_confirmed_at = ? WHERE id = ?").run(tick(), rule);
    const other = m.copy();
    const s = say(m, rule, "contradicted");
    other.import(m.file());
    const mark = (x) => (x.db.prepare("SELECT convention_confirmed_at AS at FROM knowledge WHERE id = ?").get(rule).at ? "convention" : "none");
    const seen = [marked === undefined ? "" : "", mark(m), mark(other)].slice(1);
    voided(m, s, true);
    other.import(m.file());
    const all = [...seen, mark(m), mark(other)];
    other.close();
    return all;
  },
  "12 a voided Session's contradiction in the other readers: timeline events, search order factors": (m) => {
    const rule = m.rule();
    const s = say(m, rule, "contradicted");
    voided(m, s, true);
    return [review(m, rule), timeline(m), factor(m, rule)];
  },
  "13 a hidden doubt is settled, its confirmation is voided: the doubt is back and still hidden": (m) => {
    const rule = m.rule();
    say(m, rule, "contradicted");
    m.prefer("knowledge", rule);
    const c = say(m, rule, "applied", { files: ["docs/other.md"] });
    const seen = [shown(m, rule)];
    voided(m, c, true);
    return [...seen, shown(m, rule)];
  },
  "14 a hidden doubt, the same report arrives with an earlier time": (m) => {
    const rule = m.rule();
    const s = m.session();
    const other = m.copy();
    report(other, s, rule, "contradicted");
    tick();
    must(m.store.updateSessionMetadata({ sessionId: s, completedAt: minutes(tick(), -1) }), "updated");
    report(m, s, rule, "contradicted");
    m.prefer("knowledge", rule);
    const seen = [shown(m, rule)];
    m.import(other.file());
    other.close();
    return [...seen, shown(m, rule)];
  },
  "15 the same Session said both on two computers (a conflict), then the person confirms": (m) => {
    const rule = m.rule();
    const s = m.session();
    const other = m.copy();
    report(m, s, rule, "applied");
    report(other, s, rule, "contradicted");
    m.import(other.file());
    other.close();
    const seen = [review(m, rule), lines(m, rule)];
    confirm(m, rule);
    return [...seen, review(m, rule)];
  },
  "16 a report withdrawn here comes back in an older file": (m) => {
    const rule = m.rule();
    const s = say(m, rule, "contradicted");
    const file = m.file();
    report(m, s, rule, "applied");
    m.import(file);
    return [review(m, rule), lines(m, rule)];
  },
  "17 a Session corrects itself twice": (m) => {
    const rule = m.rule();
    const s = say(m, rule, "applied");
    report(m, s, rule, "contradicted");
    report(m, s, rule, "applied");
    return [review(m, rule), lines(m, rule)];
  },
  "18 a contradiction ahead of the clock is shown and confirmed": (m) => {
    const rule = m.rule();
    say(m, rule, "contradicted", { at: minutes(tick(), 5) });
    const seen = [review(m, rule)];
    confirm(m, rule);
    return [...seen, review(m, rule)];
  },
  "19 a settled contradiction is voided while a newer one is hidden": (m) => {
    const rule = m.rule();
    const old = say(m, rule, "contradicted");
    confirm(m, rule);
    say(m, rule, "contradicted");
    m.prefer("knowledge", rule);
    const seen = [shown(m, rule)];
    voided(m, old, true);
    return [...seen, shown(m, rule)];
  },
  "21 two confirmations in one millisecond, a contradiction between them": (m) => {
    const rule = m.rule();
    const s = m.session();
    confirm(m, rule);
    must(m.store.updateSessionMetadata({ sessionId: s, contradictedKnowledgeIds: [rule] }), "updated");
    const seen = [review(m, rule)];
    must(m.store.updateKnowledge({ projectRoot: m.root, knowledgeId: rule, confirm: true }), "knowledge_updated");
    return [...seen, review(m, rule), lines(m, rule)];
  },
  "22 each of two computers confirms in the same millisecond what only it had seen": (m) => {
    const rule = m.rule();
    const [a, b] = [m.session(), m.session()];
    const other = m.copy();
    report(m, a, rule, "contradicted");
    report(other, b, rule, "contradicted");
    tick();
    for (const x of [m, other]) must(x.store.updateKnowledge({ projectRoot: x.root, knowledgeId: rule, confirm: true }), "knowledge_updated");
    m.import(other.file());
    other.import(m.file());
    const both = [review(m, rule), review(other, rule), lines(m, rule)];
    other.close();
    return both;
  },
  "23 a mark given while the contradicting Session is void, then the Session is restored, then void again": (m) => {
    const rule = m.rule();
    const s = say(m, rule, "contradicted");
    voided(m, s, true);
    const seen = [mark(m, rule)];
    voided(m, s, false);
    seen.push(marked(m, rule));
    voided(m, s, true);
    return [...seen, marked(m, rule)];
  },
  "24 a mark beside a settled doubt, then the settling Session is deleted for good": (m) => {
    const rule = m.rule();
    say(m, rule, "contradicted");
    const s = say(m, rule, "applied", { files: ["docs/other.md"] });
    const seen = [mark(m, rule)];
    voided(m, s, true);
    tick();
    must(m.store.deleteSession(s), "session_deleted");
    return [...seen, review(m, rule), marked(m, rule)];
  },
  "25 a conflict in the search order and in the list of what a Session used": (m) => {
    const rule = m.rule();
    const s = m.session();
    const other = m.copy();
    report(m, s, rule, "applied");
    report(other, s, rule, "contradicted");
    m.import(other.file());
    other.close();
    return [review(m, rule), factor(m, rule), `${m.store.knowledgeService.appliedKnowledgeIdsBySessions([s]).size} used`];
  },
  "26 one confirmation on two computers, the Session it saw is deleted for good on one": (m) => {
    const rule = m.rule();
    const s = say(m, rule, "contradicted");
    confirm(m, rule);
    const other = m.copy();
    voided(m, s, true);
    must(m.store.deleteSession(s), "session_deleted");
    const seen = (x) => (seenColumn(x) ? `${x.db.prepare("SELECT seen_json AS seen FROM knowledge_feedback WHERE knowledge_id = ? AND session_id IS NULL").get(rule).seen === "[]" ? 0 : 1} seen` : "no column");
    m.import(other.file());
    const all = [review(m, rule), seen(m)];
    other.import(m.file());
    all.push(review(other, rule), seen(other));
    other.close();
    return all;
  },
  "27 one report at two times on two computers is stored at one time": (m) => {
    const rule = m.rule();
    const s = m.session();
    const other = m.copy();
    report(other, s, rule, "contradicted");
    tick();
    must(m.store.updateSessionMetadata({ sessionId: s, completedAt: minutes(tick(), -1) }), "updated");
    report(m, s, rule, "contradicted");
    m.import(other.file());
    other.import(m.file());
    const at = (x) => x.db.prepare("SELECT group_concat(occurred_at) AS at FROM knowledge_feedback WHERE knowledge_id = ? AND session_id = ?").get(rule, s).at;
    const same = at(m) === at(other) ? "one time" : "two times";
    other.close();
    return [same];
  },
};

let must, tick;
const say = (m, rule, kind, { files = ["src/hive/frame.ts"], at } = {}) => {
  const id = m.session({ files, at });
  report(m, id, rule, kind);
  return id;
};
const report = (m, sessionId, rule, kind) => {
  tick();
  must(m.store.updateSessionMetadata({ sessionId, [`${kind}KnowledgeIds`]: [rule] }), "updated");
};
const voided = (m, sessionId, on) => {
  tick();
  must(m.store.setSessionVoid({ sessionId, voided: on, ...(on ? { reason: "Fictional." } : {}) }), "session_void_updated");
};
const confirm = (m, knowledgeId) => {
  tick();
  must(m.store.updateKnowledge({ projectRoot: m.root, knowledgeId, confirm: true }), "knowledge_updated");
};
const current = (m, knowledgeId) => m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId, view: "current" }).knowledge;
const review = (m, rule) => (current(m, rule).review ? "in doubt" : "settled");
const state = (m, rule) => JSON.stringify([current(m, rule).review ?? null, current(m, rule).lastConfirmedAt ?? null]);
const shown = (m, rule) => {
  const item = m.item("knowledge", rule);
  return item ? `${item.reason ?? ""} ${item.hidden ? "hidden" : "shown"}`.trim() : "none";
};
const seenColumn = (m) => m.db.prepare("SELECT 1 FROM pragma_table_info('knowledge_feedback') WHERE name = 'seen_json'").get();
const lines = (m, rule) =>
  m.db.prepare("SELECT COUNT(*) AS n FROM knowledge_feedback WHERE knowledge_id = ? AND reversed_at IS NULL").get(rule).n + " live reports";
const timeline = (m) =>
  `${m.db.prepare(`SELECT COUNT(*) AS n FROM knowledge_feedback f WHERE ${liveSql("f")} AND f.project_id = ?`).get(m.projectId).n} by LIVE_FEEDBACK_SQL`;
const factor = (m, rule) => `search factor ${m.store.searchIndex.evidenceFactors([rule]).get(rule) ?? 1}`;
const mark = (m, rule) => {
  tick();
  return m.store.setKnowledgeConvention({ projectRoot: m.root, knowledgeId: rule, confirmed: true }).outcome === "knowledge_updated" ? "marked" : "refused";
};
const marked = (m, rule) => (m.db.prepare("SELECT convention_confirmed_at AS at FROM knowledge WHERE id = ?").get(rule).at ? "marked" : "none");

let readKnowledgeRevision, liveSql;
if (process.env.P30_SHARD) {
  if (process.argv[2]) globalThis.p30Mutant = process.argv[2];
  const machine = await import("./machine.mjs");
  ({ must, tick } = machine);
  ({ readKnowledgeRevision } = await (process.env.P30_BASE ? base : wired)("agent-decision-order.js"));
  ({ LIVE_FEEDBACK_SQL: liveSql } = await (process.env.P30_BASE ? base : wired)("query/validity.js"));
  const answers = {};
  for (const [name, run] of Object.entries(PAIRS)) {
    const m = new machine.Machine().addProject();
    try {
      answers[name] = run(m);
    } catch (error) {
      answers[name] = [`threw: ${error.message.slice(0, 200)}`];
    }
    m.close();
  }
  process.stdout.write(JSON.stringify(answers));
} else {
  const run = (env) => {
    const { stdout, stderr } = spawnSync(process.execPath, ["--no-warnings", fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
      env: { ...process.env, P30_SHARD: "1", ...env },
      encoding: "utf8",
    });
    if (!stdout) throw new Error(stderr);
    return JSON.parse(stdout);
  };
  const named = process.argv[2] !== undefined;
  const [wired, start] = [run({}), named ? {} : run({ P30_BASE: "1" })];
  const file = fileURLToPath(new URL("pairs.json", import.meta.url));
  if (process.env.P30_WRITE) writeFileSync(file, `${JSON.stringify({ wired, start }, null, 2)}\n`);
  const kept = JSON.parse(readFileSync(file, "utf8"));
  let changed = 0;
  for (const name of Object.keys(PAIRS)) {
    const same = JSON.stringify(wired[name]) === JSON.stringify(kept.wired[name]) && (named || JSON.stringify(start[name]) === JSON.stringify(kept.start[name]));
    if (!same) changed += 1;
    if (named && same) continue;
    console.log(`${name}\n    wired: ${wired[name].join(" | ")}${same ? "" : `   (kept: ${kept.wired[name]?.join(" | ")})`}${named ? "" : `\n    start: ${start[name].join(" | ")}`}`);
  }
  console.log(changed ? `RED: ${changed} histories answer otherwise` : "GREEN");
  process.exitCode = changed ? 1 : 0;
}
