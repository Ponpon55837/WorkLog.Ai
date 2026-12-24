// The prototype on the built product: one more column and the formula, joined by editing the built files as they are
// loaded. Nothing on disk changes, and an edit whose text does not occur exactly once stops the script.
import { registerHooks } from "node:module";
import { rederive, validReports } from "./formula.mjs";

const EDITS = {
  "/packages/core/dist/project-data-columns.js": [['"kind", "occurred_at", "reversed_at"]', '"kind", "occurred_at", "reversed_at", "seen_json"]']],
  "/packages/schema/dist/index.js": [["knowledge_feedback: { reversed_at: null },", "knowledge_feedback: { reversed_at: null, seen_json: null },"]],
  "/packages/storage/dist/knowledge-service.js": [
    [".run(auditId, knowledge.id, knowledge.projectId, sessionId ?? null, kind, occurredAt);", "$&\n globalThis.proto.reported(this.db, knowledge.id, kind, auditId);"],
    ['this.db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE id = ?").run(updatedAt, confirmation.id);', "$&\n globalThis.proto.settle(this.db);"],
  ],
  "/packages/storage/dist/session-record-service.js": [['this.insertVoidAudit("session", input.sessionId, input.sessionId, projectId, input.voided, reason, occurredAt);', "$&\n globalThis.proto.settle(this.db);"]],
  "/packages/storage/dist/session-deletion-service.js": [['this.db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);', "$&\n globalThis.proto.deleted(this.db, sessionId);"]],
  "/packages/storage/dist/project-data-transfer.js": [
    // As decided: the three derived columns are neither compared nor chosen; each computer keeps what it derives.
    ['knowledge: ["convention_confirmed_at", "convention_withdrawal_json"]', 'knowledge: ["convention_confirmed_at", "convention_withdrawal_json", "last_confirmed_at", "last_confirmed_session_id", "review_json"]'],
    ["const reversed = reversedConfirmations(", "const reversed = true ? [] : reversedConfirmations("],
    ["const preview = previewFromPlan(plan);\n            const importedAt", "globalThis.proto.imported(this.db, plan);\n            $&"],
  ],
};
registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    const edits = Object.entries(EDITS).find(([path]) => url.endsWith(path))?.[1];
    if (!edits) return loaded;
    let source = String(loaded.source);
    for (const [from, to] of edits) {
      if (source.split(from).length !== 2) throw new Error(`Not exactly once in ${url}: ${from}`);
      source = source.replace(from, () => to.replace("$&", () => from));
    }
    return { ...loaded, source };
  },
});

const proto = (globalThis.proto = {
  wrong: process.env.WRONG ?? null,
  /** The suggested fix: the Session IDs the reader was given. Unset: every contradiction valid at the write, as the brief says. */
  shown: undefined,
  /** This write comes from a product of before the column. */
  old: false,
  changed: 0,
  settle: (db) => (proto.changed = rederive(db, proto.wrong)),
  reported(db, knowledgeId, kind, id) {
    if (kind === "manual_confirm" && !proto.old) {
      const against = validReports(db, knowledgeId, proto.wrong).filter((each) => each.kind === "contradicted" && (!proto.shown || proto.shown.includes(each.session)));
      const seen = [...new Set(against.map((each) => (proto.wrong === "seen holds row IDs" ? each.id : each.session)))].sort();
      db.prepare("UPDATE knowledge_feedback SET seen_json = ? WHERE id = ?").run(JSON.stringify(seen), id);
      if (proto.wrong === "confirm reverses the contradictions") db.prepare("UPDATE knowledge_feedback SET reversed_at = (SELECT occurred_at FROM knowledge_feedback WHERE id = ?) WHERE knowledge_id = ? AND kind = 'contradicted' AND reversed_at IS NULL").run(id, knowledgeId);
    }
    proto.settle(db);
  },
  deleted(db, sessionId) {
    if (proto.wrong === "deletion rewrites seen") {
      for (const { id, seen } of db.prepare("SELECT id, seen_json AS seen FROM knowledge_feedback WHERE seen_json LIKE ?").all(`%${sessionId}%`))
        db.prepare("UPDATE knowledge_feedback SET seen_json = ? WHERE id = ?").run(JSON.stringify(JSON.parse(seen).filter((each) => each !== sessionId)), id);
    }
    proto.settle(db);
  },
  /** The decided merge of one report on two computers: the earlier time and the earliest withdrawal. */
  imported(db, plan) {
    const same = db.prepare("SELECT id, occurred_at AS at, reversed_at AS reversed FROM knowledge_feedback WHERE id = ?1 OR (session_id IS NOT NULL AND knowledge_id = ?2 AND session_id = ?3 AND kind = ?4)");
    for (const { row } of plan.rows.knowledge_feedback)
      for (const here of same.all(row.id, row.knowledge_id, row.session_id ?? null, row.kind)) {
        const at = row.occurred_at < here.at ? row.occurred_at : here.at;
        const reversed = [here.reversed, row.reversed_at].filter(Boolean).sort()[0] ?? null;
        if (at !== here.at || reversed !== here.reversed) db.prepare("UPDATE knowledge_feedback SET occurred_at = ?, reversed_at = ? WHERE id = ?").run(at, reversed, here.id);
      }
    if (proto.wrong === "the import fills seen") {
      for (const { id, knowledge_id: k } of db.prepare("SELECT id, knowledge_id FROM knowledge_feedback WHERE kind = 'manual_confirm'").all())
        db.prepare("UPDATE knowledge_feedback SET seen_json = ? WHERE id = ?").run(JSON.stringify(validReports(db, k).filter((each) => each.kind === "contradicted").map((each) => each.session).sort()), id);
    }
    proto.settle(db);
  },
});
/** The migration: one nullable column, no value filled in. */
export const migrate = (db) => db.exec("ALTER TABLE knowledge_feedback ADD COLUMN seen_json TEXT CHECK (seen_json IS NULL OR kind = 'manual_confirm')");
export { proto };
const world = await import("./world.mjs");
export const { Computer, check, clock, expect, finish, iso, scratch, ROOT } = world;
/** A computer with the column. `old`: it still runs the product of before, so its confirmations and files have none. */
export class Upgraded extends Computer {
  constructor(name, root, options = {}) {
    super(name, root, options);
    this.old = options.old ?? false;
    migrate(this.db);
  }
  tick() {
    super.tick();
    proto.old = this.old;
  }
  export() {
    const bundle = super.export();
    if (this.old) for (const row of bundle.tables.knowledge_feedback) delete row.seen_json;
    return bundle;
  }
  confirmations(id) {
    return this.db.prepare("SELECT id, occurred_at AS at, seen_json AS seen, reversed_at AS reversed FROM knowledge_feedback WHERE knowledge_id = ? AND kind = 'manual_confirm' ORDER BY occurred_at").all(id);
  }
  withdraw(id, since) {
    this.tick();
    return this.store.knowledgeService.withdrawConfirmation(this.projectId, id, since);
  }
  delete(sessionId) {
    this.tick();
    return this.store.deleteSession(sessionId);
  }
}
