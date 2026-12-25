// The reminders of the model. `setup` leaves one that can be hidden; `related` adds a record that is certainly about it.
import { FRAME, must } from "./world.mjs";
import { Truth } from "./truth.mjs";

const COMMON = ["hide", "snooze", "expire", "unrelated", "import"];
const WITH_RECORDS = [...COMMON, "related", "void", "restore", "touch"];

export const KINDS = {
  未結項: {
    letters: WITH_RECORDS,
    setup(p) {
      const first = p.session({ items: ["Fictional item one"] });
      const second = p.session({ items: ["Fictional item two"] });
      return { kind: "outstanding", sourceId: p.id, truth: new Truth("outstanding", [first, second]) };
    },
    related: (p) => p.session({ items: ["Fictional open item"] }),
  },
  補資料: {
    letters: WITH_RECORDS,
    setup(p) {
      const records = [p.session({ files: null }), p.session({ files: null })];
      return { kind: "metadata", sourceId: p.id, truth: new Truth("metadata", records) };
    },
    related: (p) => p.session({ files: null }),
  },
  "Knowledge 可能過時": {
    letters: [...WITH_RECORDS, "rewrite", "conflict"],
    setup(p) {
      const rule = p.rule();
      const records = [p.session({ files: [FRAME] }), p.session({ files: [FRAME] })];
      return { kind: "knowledge", sourceId: rule, truth: new Truth("knowledge", records) };
    },
    related: (p) => p.session({ files: [FRAME] }),
    conflict: (p, { sourceId }) => p.session({ contradicts: [sourceId] }),
    rewrite: (p, { sourceId }) => p.editRule(sourceId),
  },
  "知識頁 有新資料": {
    letters: [...WITH_RECORDS, "rewrite", "undetermined"],
    // Requested as well, so the reminder stays when fewer than three Sessions wait.
    setup(p) {
      const source = p.session({ files: [FRAME] });
      const page = p.writePage([source]);
      const records = [1, 2, 3].map(() => p.session({ files: [FRAME] }));
      p.requestPage();
      return { kind: "knowledge_page", sourceId: page, truth: new Truth("page", records, { standing: true }) };
    },
    related: (p) => p.session({ files: [FRAME] }),
    rewrite: (p, { sourceId }) => p.editPage(sourceId),
    checks: true,
    undetermined: (p) => p.session({ files: null }),
  },
  決策: {
    letters: [...COMMON, "touch"],
    setup(p) {
      const session = p.session({ decisions: ["Fictional decision."] });
      const { id } = p.store.db.prepare("SELECT id FROM session_decisions WHERE session_id = ?").get(session);
      return { kind: "decision", sourceId: id, truth: new Truth("decision", [session]) };
    },
  },
  報告請求: {
    letters: COMMON,
    setup(p) {
      p.session();
      const input = { period: "day", date: "2030-01-01", timeZone: "UTC", projectId: p.id };
      const { request } = must(p.store.createReportSynthesisRequest(input), "report_synthesis_request");
      return { kind: "synthesis", sourceId: request.id, truth: new Truth("synthesis", [], { standing: true }) };
    },
  },
};
