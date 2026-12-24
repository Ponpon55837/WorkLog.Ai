// The import with the version vector (甲 + comparison of the last round) and what this round adds: rows a local rule would
// change are not applied, `merge`, and a person's choice for a listed row. The product plans and writes everything else.
import { content, versions } from "./lab.mjs";

const { TABLES, contentOf, sameButCleared } = content;
const { contentsOf, vectorsOf, decide, joined, read, write } = versions;
const keyOf = (table, id) => `${table} ${id}`;
const split = (key) => [key.slice(0, key.indexOf(" ")), key.slice(key.indexOf(" ") + 1)];
const plusOne = (vv, author) => ({ ...vv, [author]: (vv[author] ?? 0) + 1 });
const sameVector = (x, y) => JSON.stringify(joined(x, {})) === JSON.stringify(joined(y, {}));

/**
 * What is done where the tail of the import (`archiveKnowledge`, `revertConfirmation`) would change a row that is here.
 *   blocks  a row the plan takes from the file is not taken: it stays as it is here and is listed (the brief's rule)
 *   tells   a row that stays, and that the tail changes all the same, is listed too
 *   causes  a row the plan takes is not taken either where it is why the tail would change a row that stays
 *   agreed  the simpler candidate: a row in divergence is no reason to archive another one
 */
export const RULES = {
  none: {},
  brief: { blocks: true },
  told: { blocks: true, tells: true },
  causes: { blocks: true, causes: true, tells: true },
  agreed: { agreed: true },
};

/** The content of a Knowledge row after the tail: what the two product functions write, for the content columns. */
function afterTail(db, row, archived, reverted) {
  const next = { ...row };
  if (archived) next.status = "archived";
  if (reverted) {
    const { lastConfirmedAt: at, lastConfirmedSessionId: session, review } = reverted;
    const found = session && db.prepare("SELECT 1 FROM sessions WHERE id = ? AND project_id = ?").get(session, row.project_id);
    next.last_confirmed_at = at && (!session || found) ? at : null;
    next.last_confirmed_session_id = found ? session : null;
    if (!row.review_json && review) next.review_json = JSON.stringify(review);
  }
  return contentOf("knowledge", next);
}

/** The active rows that replace `id`, over the rows as the plan leaves them. */
function replacements(rowOf, ids, id) {
  const found = [];
  const seen = new Set([id]);
  for (let level = [id]; level.length > 0; ) {
    level = ids.filter((each) => !seen.has(each) && level.includes(rowOf(each).supersedes_id));
    for (const each of level) {
      seen.add(each);
      if (rowOf(each).status === "active") found.push(`knowledge ${each}`);
    }
  }
  return found;
}

/**
 * `choices`: key -> "file" or "local", what a person picked for a listed row. `off`: the product rewrites switched off.
 * `wrong`: a wrong version of one step. `dry`: the product's preview, so only what would be listed. Returns what is listed with its reason and cause, and what was walked.
 */
export function importFile(machine, file, { strategy = "newer-wins", rule = RULES.told, choices = new Map(), off = [], wrong = {}, decision, dry = false } = {}) {
  const { db } = machine.store;
  const { replica } = db.prepare("SELECT replica FROM version_local").get();
  const local = { contents: contentsOf(db), vectors: vectorsOf(db) };
  const theirs = new Map(TABLES.flatMap((table) => file.bundle.tables[table].map((row) => [keyOf(table, row.id), contentOf(table, row)])));
  const verdicts = new Map();
  for (const [key, sent] of theirs) {
    const own = local.vectors.get(key);
    verdicts.set(key, own === undefined ? "add" : decide(file.vectors.get(key) ?? {}, own, local.contents.get(key) === sent, decision));
  }
  const takes = (key) => (choices.has(key) ? choices.get(key) === "file" : verdicts.get(key) === "apply" && strategy === "newer-wins");
  let blocked = new Map();
  let changedHere = new Map();
  let rounds = 0;
  let dispositions = new Map();
  let planned;
  const walked = [];
  const written = new Set();
  const put = (key, vv) => {
    const [table, id] = split(key);
    if (!sameVector(read(db, table, id), vv)) write(db, table, id, vv);
  };
  const fileVector = (key) => file.vectors.get(key) ?? {};

  globalThis.ruleHook = {
    chosen: (table, row) => choices.get(keyOf(table, row.id)) === "file",
    noHead: (id) => Boolean(rule.agreed) && ["diverged", "unknown"].includes(verdicts.get(keyOf("knowledge", id))) && !choices.has(keyOf("knowledge", id)),
    /**
     * An inflationary fixed point: every round blocks at least one more row the plan takes, so there are at most
     * (rows taken) + 1 rounds, each one walk of the chains of the rows written.
     */
    tail(_db, rows, plan, hydrate) {
      blocked = new Map();
      rounds = 0;
      const entries = new Map(rows.knowledge.map((entry) => [String(entry.row.id), entry]));
      const writes = (entry) => entry?.disposition === "add" || entry?.disposition === "update";
      const stored = new Map(db.prepare("SELECT * FROM knowledge").all().map((row) => [row.id, row]));
      const rowOf = (id) => (writes(entries.get(id)) ? hydrate(entries.get(id).row) : (stored.get(id) ?? {}));
      for (;;) {
        rounds += 1;
        const tail = plan(db, rows);
        const reverted = new Map(tail.reversed.map(({ id, before }) => [id, before]));
        const ids = [...new Set([...stored.keys(), ...entries.keys()])];
        const why = (id) => [...(tail.superseded.includes(id) ? replacements(rowOf, ids, id) : []), ...(reverted.has(id) ? ["a confirmation withdrawn"] : [])];
        const changed = [...new Set([...tail.superseded, ...reverted.keys()])].filter(
          (id) => stored.has(id) && afterTail(db, rowOf(id), tail.superseded.includes(id), reverted.get(id)) !== contentOf("knowledge", rowOf(id)),
        );
        const isTaken = (id) => writes(entries.get(id)) && stored.has(id) && takes(keyOf("knowledge", id));
        // A row a person picked is no longer in question: what it changes is told, and it is not blocked for it.
        const isCause = (id) => isTaken(id) && !choices.has(keyOf("knowledge", id));
        const taken = changed.filter(isTaken);
        const reasons = new Map(taken.map((id) => [id, why(id)]));
        if (rule.causes)
          for (const id of changed.filter((each) => !isTaken(each)))
            for (const cause of why(id)) {
              const other = cause.startsWith("knowledge ") && split(cause)[1];
              if (!other || !isCause(other) || reasons.has(other)) continue;
              taken.push(other);
              reasons.set(other, [keyOf("knowledge", id)]);
            }
        if (!rule.blocks || taken.length === 0) {
          changedHere = new Map(changed.filter((id) => !taken.includes(id)).map((id) => [keyOf("knowledge", id), why(id)]));
          planned = rows;
          return tail;
        }
        for (const id of taken) {
          blocked.set(keyOf("knowledge", id), reasons.get(id));
          Object.assign(entries.get(id), { disposition: "conflict", reason: "a local rule would change it", category: "content" });
        }
        if (wrong.oneRound) {
          planned = rows;
          return plan(db, rows);
        }
      }
    },
    overruled(table, id, overruled, current, row) {
      if (table !== "outstanding_items" || !overruled.has(id)) return undefined;
      walked.push({ what: "overruled", key: keyOf(table, id), fileWins: overruled.get(id), here: current.status, sent: row.status, verdict: verdicts.get(keyOf(table, id)) });
      return off.includes("overruled") ? undefined : overruled.get(id);
    },
    keptVerdict(current, row) {
      walked.push({ what: "keepLocalVerdict", key: keyOf("session_decisions", row.id), here: current.review_status, sent: row.review_status, verdict: verdicts.get(keyOf("session_decisions", row.id)) });
      return off.includes("keepLocalVerdict");
    },
    citation(table, id, cited, chosen, current) {
      if (TABLES.includes(table)) walked.push({ what: "chosenCitations", key: keyOf(table, id), cited: cited ?? null, chosen, here: current?.review_request_id ?? null, verdict: verdicts.get(keyOf(table, id)) });
    },
  };
  globalThis.versionHook = {
    order(table, row, byTime) {
      const key = keyOf(table, row.id);
      const verdict = verdicts.get(key);
      if (verdict === undefined) return byTime;
      if (choices.has(key)) return choices.get(key) === "file" ? "newer" : "older";
      // Equal content: only write times differ. They are taken by time where the import updates; `merge` has nothing to ask.
      if (verdict === "same") return strategy === "newer-wins" ? (byTime ?? "older") : "older";
      return { apply: "newer", keep: "older", equal: "older" }[verdict];
    },
    newerTitle(row, byTime) {
      const key = keyOf("knowledge_pages", row.id);
      if (choices.has(key)) return choices.get(key) === "file";
      return verdicts.get(key) === "same" ? byTime : verdicts.get(key) === "apply";
    },
    wrote(_db, table, row) {
      const key = keyOf(table, row.id);
      const verdict = verdicts.get(key);
      if (!TABLES.includes(table) || verdict === undefined) return;
      written.add(key);
      const own = local.vectors.get(key);
      const vv = fileVector(key);
      // A row that was not here is only added: there was nothing to choose between.
      if (choices.get(key) === "file" && own !== undefined) return put(key, plusOne(joined(own, vv), replica));
      const now = contentOf(table, db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(row.id));
      const alike = (one) => now === one || sameButCleared(table, now, one);
      if (verdict === "same") return put(key, joined(own, vv));
      if (verdict === "add" || takes(key)) return put(key, alike(theirs.get(key)) ? vv : plusOne(vv, replica));
      // The plan wrote a row the vectors keep: a place, a citation, or a status of `overruled`.
      put(key, alike(local.contents.get(key)) ? own : plusOne(own, replica));
    },
    settle() {
      const now = vectorsOf(db);
      for (const [key, vv] of now) {
        if (written.has(key)) continue;
        if (choices.get(key) === "local" && theirs.has(key)) put(key, wrong.choiceKeeps ? vv : plusOne(joined(vv, fileVector(key)), replica));
        else if (choices.get(key) === "file" && blocked.has(key) && wrong.blockedJoins) put(key, plusOne(joined(vv, fileVector(key)), replica));
        else if (verdicts.get(key) === "same") put(key, joined(vv, fileVector(key)));
      }
      dispositions = new Map(TABLES.flatMap((table) => planned[table].map((entry) => [keyOf(table, entry.row.id), entry])));
    },
  };
  try {
    const result = dry ? machine.store.previewProjectDataImport({ bundle: file.bundle, strategy }) : machine.store.importProjectData({ bundle: file.bundle, strategy });
    if (!dry && result.outcome !== "project_data_imported") throw new Error(JSON.stringify(result).slice(0, 300));
    const listed = new Map();
    for (const [key, verdict] of verdicts) {
      if (choices.has(key)) continue;
      if (verdict === "diverged" || verdict === "unknown") listed.set(key, { why: verdict, cause: [] });
      else if (verdict === "apply" && strategy !== "newer-wins") listed.set(key, { why: "newer in the file", cause: [] });
    }
    for (const [key, cause] of blocked) listed.set(key, { why: "a local rule would change it", cause });
    if (rule.tells) for (const [key, cause] of changedHere) listed.set(key, { why: "changed here by a local rule", cause, also: listed.get(key)?.why });
    return { result, listed, verdicts, blocked, changedHere, rounds, walked, dispositions };
  } finally {
    globalThis.versionHook = undefined;
    globalThis.ruleHook = undefined;
  }
}

/**
 * What a person answers to a list. A row listed for a rule is one question with the rows that caused it, so the answer
 * goes to them too: "file" for O alone cannot hold while the row that replaces it stays active here.
 */
const forAll = (side) => (listed) => new Map([...listed].flatMap(([key, { cause }]) => [key, ...cause.filter((each) => each.startsWith("knowledge "))].map((each) => [each, side])));
export const PICKS = {
  file: forAll("file"),
  local: forAll("local"),
  /** One row after the other, without the rows behind it. */
  "file, alone": (listed) => new Map([...listed.keys()].map((key) => [key, "file"])),
};
