// Two computers, every short history of the product's own writes, files sent both ways and old files sent again.
// The answer comes from a list of writes kept here as plain objects: which write each copy has seen. It reads no
// version column and shares no code with the product.
//
// Clocks: `clean` agree; `unstored` is `clean` where computer a holds and sends rows without a content time, as rows
// from before the column do; in `behind` the clock of b is an hour late.
//
//   node model.mjs <version|advance|start> <clean|unstored|behind> <every|kinds|title,link,...> <depth> [shard/shards] [wrong version]
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { isMainModule } from "../../../scripts/main-module.mjs";
import { product } from "./copy.mjs";
import { WRONG } from "./wrong-versions.mjs";

const RealDate = Date;
const START_TIME = RealDate.UTC(2030, 0, 1, 12);
const MINUTE = 60_000;
let clock = START_TIME;
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length ? args : [clock]));
  }
  static now() {
    return clock;
  }
};

const other = (side) => (side === "a" ? "b" : "a");
/** Every write; and one of each kind, for longer histories. */
const WRITES = {
  every: ["title", "files", "sources", "decisions", "void", "review", "link", "evidence", "report"],
  kinds: ["sources", "decisions", "void", "review", "link"],
};

/** Answers with which the product turns a write away: the history ends there. */
const REFUSED = new Set(["skipped", "not_found"]);

/** What changes the Session itself: all a clock that is behind can order here, and all a row without a content time can. */
const OWN = ["title", "files", "sources", "decisions", "void", "send", "resend"];

/** The Session's own content: a write makes a new version, which knows every version it was made on top of. */
function written(version, at, change) {
  return { id: `v${at}`, at, seen: new Set([...version.seen, version.id]), content: { ...version.content, ...change } };
}

/** The writes beside the Session: each is a row of its own, and the later write to one row stands. */
function laterRow(left, right) {
  return (right?.at ?? -1) > (left?.at ?? -1) ? right : left;
}

function applied(copy, kind, at) {
  const { version, rows } = copy;
  const has = version.content;
  const row = (name, value) => ({ version, rows: { ...rows, [name]: { at, value } } });
  const own = (change) => ({ version: written(version, at, change), rows });
  if (kind === "title") return own({ title: `Title ${at}` });
  if (kind === "files") return own({ files: `src/${at}.ts`, sources: "agent" });
  if (kind === "sources") return own({ sources: has.sources === "git" ? "agent" : "git" });
  if (kind === "decisions") return own({ decisions: `Decision ${at}` });
  if (kind === "void") return own({ voided: !has.voided });
  if (kind === "review") return row("review", rows.review?.value === "confirmed" ? "rejected" : "confirmed");
  if (kind === "link") return row("link", !rows.link?.value);
  if (kind === "evidence") return row("evidence", rows.evidence?.value === "stands" ? "voided" : "stands");
  return copy; // A report changes neither the Session's content nor a row this model follows.
}

/** The copy `held` after it read `sent`; undefined where the two were edited apart and `concurrent` cannot say. */
function received(held, sent, concurrent) {
  const names = new Set([...Object.keys(held.rows), ...Object.keys(sent.rows)]);
  const rows = Object.fromEntries([...names].map((name) => [name, laterRow(held.rows[name], sent.rows[name])]));
  const [mine, theirs] = [held.version, sent.version];
  let version;
  if (mine.id === theirs.id || mine.seen.has(theirs.id)) version = mine;
  else if (theirs.seen.has(mine.id)) version = theirs;
  else version = concurrent(mine, theirs);
  return { version, rows };
}

const expectedOf = ({ version, rows }) => ({
  ...version.content,
  review: rows.review?.value ?? "pending",
  link: Boolean(rows.link?.value),
  evidence: rows.evidence?.value ?? "none",
});

export async function explore({ build, mode, writes = "every", depth, shard = 0, shards = 1, wrong, stopAtFirst = false }) {
  const edits = wrong ? WRONG[wrong].edits : [];
  const { WorkIntelligenceStore } = await product(build, edits);
  const memory = mkdtempSync(join(tmpdir(), "p3-model-"));
  const root = join(memory, "orchard");
  mkdirSync(root);
  const behind = mode === "behind";
  const unstored = mode === "unstored";
  const events = ["a", "b"].flatMap((side) =>
    [...(WRITES[writes] ?? writes.split(",")), "send", "resend"]
      .filter((kind) => !(behind || (unstored && side === "a")) || OWN.includes(kind))
      .map((kind) => ({ side, kind })),
  );
  const counts = { nodes: 0, refused: 0, syncs: 0, counterexamples: 0 };
  const states = new Set();
  const outcomes = {};
  const found = [];
  let serial = 0;
  const open = (path) => {
    const store = new WorkIntelligenceStore(path, { backup: { directory: join(memory, "backups") } });
    store.db.exec("PRAGMA synchronous = OFF");
    return store;
  };
  const shut = (store) => {
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    store.close();
  };
  const forked = (path) => {
    const copy = join(memory, `${serial++}.db`);
    copyFileSync(path, copy);
    return copy;
  };
  const drop = (path) => ["", "-wal", "-shm"].forEach((end) => rmSync(path + end, { force: true }));
  const setClock = (side, at) => (clock = START_TIME + at * MINUTE - (behind && side === "b" ? 60 * MINUTE : 0));
  const forget = (side, store) => {
    if (unstored && side === "a") store.db.exec("UPDATE sessions SET content_updated_at = NULL");
  };
  const read = (side, store, bundle) => {
    const answer = store.importProjectData({ bundle, strategy: "newer-wins" });
    forget(side, store);
    return answer;
  };
  const outOf = (store) => JSON.stringify(store.exportProjectData({ type: "all" }));

  // Both computers start with the same Session, its neighbour, the link between them, and one decision. The link is made
  // before the copies part: one made on each is two rows with two ids, which is a matter of links, not of Session versions.
  setClock("a", 0);
  const first = { a: join(memory, "a.db"), b: join(memory, "b.db") };
  const seed = open(first.a);
  const project = seed.addProject("Orchard", root);
  seed.updateProject(project.id, { status: "tracked" });
  const finalize = (key, decisions) =>
    seed.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: "Title 0",
      summary: "Fictional.",
      changedFiles: ["src/0.ts"],
      workSummary: { outcomes: [], scope: [], decisions, verification: [], nextSteps: [] },
    }).session.id;
  const session = finalize("one", [{ text: "Decision 0", origin: "agent_autonomous" }]);
  const neighbour = finalize("two", []);
  seed.linkSessions({ sessionId: neighbour, relatedSessionId: session, relation: "related", linked: true });
  const rule = seed.recordKnowledge({
    projectRoot: root,
    kind: "pattern",
    title: "Fictional rule",
    body: "Fictional.",
    idempotencyKey: "rule",
  });
  const ruleId = rule.knowledge?.id;
  if (!ruleId) throw new Error(`No rule: ${JSON.stringify(rule)}`);
  const decision = seed.db.prepare("SELECT id FROM session_decisions WHERE session_id = ?").get(session).id;
  forget("a", seed);
  const firstFile = outOf(seed);
  shut(seed);
  const second = open(first.b);
  read("b", second, JSON.parse(firstFile));
  second.updateProject(project.id, { status: "tracked" });
  shut(second);
  const content = { title: "Title 0", files: "src/0.ts", sources: "agent", decisions: "Decision 0", voided: false };
  const rows = { link: { at: 0, value: true } };
  const same = { version: { id: "v0", at: 0, seen: new Set(), content }, rows };

  const actual = (store) => {
    const get = (sql, ...values) => store.db.prepare(sql).get(...values);
    const row = get("SELECT * FROM sessions WHERE id = ?", session);
    const provenance = JSON.parse(row.changed_files_provenance_json ?? "[]")[0]?.sources?.join("+") ?? null;
    const evidence = get("SELECT voided_at FROM evidence WHERE session_id = ?", session);
    return {
      title: row.title,
      files: JSON.parse(row.changed_files_json)[0],
      sources: provenance,
      decisions: get("SELECT text FROM session_decisions WHERE session_id = ? AND retired_at IS NULL", session)?.text,
      voided: row.voided_at !== null,
      review: get("SELECT review_status AS s FROM session_decisions WHERE id = ?", decision)?.s ?? "pending",
      link: Boolean(get("SELECT 1 FROM session_links WHERE removed_at IS NULL")),
      evidence: evidence ? (evidence.voided_at ? "voided" : "stands") : "none",
    };
  };

  const write = (store, kind, at, held) => {
    const has = held.version.content;
    if (kind === "title") return store.updateSessionTitle({ sessionId: session, title: `Title ${at}` });
    if (kind === "files")
      return store.updateSessionMetadata({
        sessionId: session,
        changedFiles: [`src/${at}.ts`],
        changedFilesMode: "replace",
      });
    if (kind === "sources")
      return store.updateSessionMetadata({
        sessionId: session,
        changedFiles: [has.files],
        changedFilesProvenance: [{ path: has.files, sources: [has.sources === "git" ? "agent" : "git"] }],
      });
    if (kind === "decisions")
      return store.updateSessionWorkSummary({
        sessionId: session,
        idempotencyKey: `list-${at}`,
        mode: "patch",
        workSummary: { decisions: [{ text: `Decision ${at}`, origin: "agent_autonomous" }] },
      });
    if (kind === "void")
      return store.setSessionVoid({ sessionId: session, voided: !has.voided, ...(has.voided ? {} : { reason: "Fictional." }) });
    if (kind === "review")
      return store.reviewSessionDecision({
        decisionId: decision,
        projectRoot: root,
        reviewStatus: held.rows.review?.value === "confirmed" ? "rejected" : "confirmed",
      });
    if (kind === "link")
      return store.linkSessions({
        sessionId: neighbour,
        relatedSessionId: session,
        relation: "related",
        linked: !held.rows.link?.value,
      });
    if (kind === "report") return store.updateSessionMetadata({ sessionId: session, appliedKnowledgeIds: [ruleId] });
    const evidence = held.rows.evidence;
    if (!evidence)
      return store.attachEvidence({ sessionId: session, kind: "test", reference: "run", summary: "Fictional." });
    const { id } = store.db.prepare("SELECT id FROM evidence WHERE session_id = ?").get(session);
    const voided = evidence.value === "stands";
    return store.setEvidenceVoid({ evidenceId: id, voided, ...(voided ? { reason: "Fictional." } : {}) });
  };

  const report = (history, problem, expected, got) => {
    counts.counterexamples += 1;
    if (found.length < 3) found.push({ history: history.map((e) => `${e.side}:${e.kind}`).join(" "), problem, expected, got });
  };
  /** Compares one copy with the model's; where clocks differ, a copy edited apart may take either side whole. */
  const check = (history, where, copy, store) => {
    const [expected, got] = [JSON.stringify(expectedOf(copy)), JSON.stringify(actual(store))];
    if (expected !== got) report(history, where, expected, got);
    return expected === got;
  };
  /** Between clocks that agree no two edits have the same time: an import has nothing to ask about a Session. */
  const agreed = (history, where, { conflicts }) => {
    if (!behind && conflicts.sessions) report(history, where, "no conflict", JSON.stringify(conflicts));
  };
  const take = (store, held, sent) => {
    const later = (mine, theirs) => {
      if (!behind) return mine.at > theirs.at ? mine : theirs;
      const got = JSON.stringify(actual(store));
      const isTheirs = got === JSON.stringify({ ...JSON.parse(got), ...theirs.content });
      return isTheirs ? theirs : mine;
    };
    return received(held, sent, later);
  };
  // What both computers must agree on to the byte. Evidence made on each keeps its own id, as before this change,
  // so for those the comparison with the model is the whole test.
  const uncompared = { updated_at: 0, redaction_count: 0, ...(unstored ? { content_updated_at: 0 } : {}) };
  const shared = (file) => {
    const { tables } = JSON.parse(file);
    const rows = {};
    for (const name of ["sessions", "session_decisions"])
      rows[name] = (tables[name] ?? [])
        .map((row) => ({ ...row, ...(name === "sessions" ? uncompared : {}) }))
        .sort((x, y) => (x.id < y.id ? -1 : 1));
    return JSON.stringify(rows);
  };

  const settle = (history, node) => {
    counts.syncs += 1;
    const at = history.length + 1;
    const paths = { a: forked(node.paths.a), b: forked(node.paths.b) };
    const stores = { a: open(paths.a), b: open(paths.b) };
    const copies = { ...node.copies };
    let good = true;
    // Both files are written before either is read, as two people would do it: each import works on its own.
    const files = { a: outOf(stores.a), b: outOf(stores.b) };
    const before = { ...copies };
    for (const to of ["b", "a"]) {
      setClock(to, at);
      agreed(history, `both ways, into ${to}`, read(to, stores[to], JSON.parse(files[other(to)])));
      copies[to] = take(stores[to], before[to], before[other(to)]);
      good &&= check(history, `both ways, into ${to}`, copies[to], stores[to]);
    }
    if (good && copies.a.version.id === copies.b.version.id) {
      const now = { a: outOf(stores.a), b: outOf(stores.b) };
      if (shared(now.a) !== shared(now.b)) report(history, "the two computers differ", shared(now.a), shared(now.b));
      for (const to of ["a", "b"]) {
        const answer = read(to, stores[to], JSON.parse(now[other(to)]));
        agreed(history, `sent again into ${to}`, answer);
        if (answer.changed) report(history, `sent again into ${to}`, "nothing written", "written");
      }
    }
    for (const side of ["a", "b"]) {
      shut(stores[side]);
      drop(paths[side]);
    }
  };

  const keyOf = (node) => {
    const seen = ({ version, rows }) => [version.id, [...version.seen], version.content, rows];
    return JSON.stringify([seen(node.copies.a), seen(node.copies.b), node.files.a.length, node.files.b.length]);
  };
  let branch = 0;
  const visit = (history, node) => {
    // Every part walks the first two levels; one of them counts and settles those.
    if (history.length > 1 || shard === 0) {
      counts.nodes += 1;
      states.add(keyOf(node));
      settle(history, node);
    }
    if (history.length === depth) return;
    for (const event of events) {
      if (stopAtFirst && counts.counterexamples) return;
      if (history.length === 1 && branch++ % shards !== shard) continue;
      const { side, kind } = event;
      const at = history.length + 1;
      const next = [...history, event];
      const sending = kind === "send" || kind === "resend";
      const target = sending ? other(side) : side;
      // The first file of A is what made B; a resend is the oldest file that computer has written.
      const file = kind === "resend" ? node.files[side][0] : undefined;
      if (kind === "resend" && !file) continue;
      const path = forked(node.paths[target]);
      const store = open(path);
      let copies;
      let files = node.files;
      if (sending) {
        let sent = file;
        if (!sent) {
          const from = open(node.paths[side]);
          sent = { text: outOf(from), copy: node.copies[side] };
          shut(from);
          files = { ...files, [side]: [...files[side], sent] };
        }
        setClock(target, at);
        agreed(next, "after the event", read(target, store, JSON.parse(sent.text)));
        copies = { ...node.copies, [target]: take(store, node.copies[target], sent.copy) };
      } else {
        setClock(side, at);
        const { outcome } = write(store, kind, at, node.copies[side]) ?? {};
        outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
        if (REFUSED.has(outcome)) {
          counts.refused += 1;
          const { voided, decisions } = node.copies[side].version.content;
          if (!voided && decisions === "Decision 0") report(next, "refused without a reason", "written", outcome);
          shut(store);
          drop(path);
          continue;
        }
        forget(side, store);
        copies = { ...node.copies, [side]: applied(node.copies[side], kind, at) };
      }
      const fine = check(next, "after the event", copies[target], store);
      shut(store);
      if (fine) visit(next, { paths: { ...node.paths, [target]: path }, copies, files });
      drop(path);
    }
  };
  visit([], { paths: first, copies: { a: same, b: same }, files: { a: [{ text: firstFile, copy: same }], b: [] } });
  rmSync(memory, { recursive: true, force: true });
  return { ...counts, states: states.size, outcomes, found, keys: states };
}

if (isMainModule(import.meta)) {
  const [build = "version", mode = "clean", writes = "every", depth = "2", part = "1/1", wrong] = process.argv.slice(2);
  const [shard, shards] = part.split("/").map(Number);
  const options = { build, mode, writes, depth: Number(depth), shard: shard - 1, shards, wrong };
  const { keys, ...result } = await explore({ ...options, stopAtFirst: Boolean(wrong) });
  // run.mjs asks for the states too, to count each one once over all parts.
  if (process.send) process.send({ ...result, keys: [...keys] });
  else console.log(JSON.stringify({ ...options, ...result }, null, 1));
}
