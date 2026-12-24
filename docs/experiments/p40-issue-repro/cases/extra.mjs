// Three observations that belong to no issue. They are recorded as they are and judged by nobody.
import { isMainModule } from "../../../../scripts/main-module.mjs";
import { exportOf, inWorld, ok } from "../world.mjs";

const summaryOf = (result) =>
  Object.fromEntries(
    ["additions", "updates", "keptLocal", "conflicts", "skipped"]
      .map((key) => [key, Object.fromEntries(Object.entries(result[key]).filter(([, count]) => count > 0))])
      .filter(([key, counts]) => key !== "skipped" && Object.keys(counts).length > 0),
  );

const conflictsOf = (result) => result.conflictDetails.map(({ table, category }) => `${table}:${category}`);

/** Two copies whose only difference is `updated_at`: what importing again says. */
function onlyUpdatedAt() {
  return inWorld((world) => {
    const { store: a, projectId } = world.tracked("a");
    const sessionId = world.finalize(a);
    ok(
      a.recordKnowledge({
        projectRoot: world.root,
        idempotencyKey: "k",
        sessionId,
        kind: "gotcha",
        title: "Frost",
        body: "Cover.",
      }),
      "knowledge_recorded",
    );
    const bundle = exportOf(a, projectId);
    const b = world.machine("b");
    b.importProjectData({ bundle });
    const seen = {};
    for (const table of ["sessions", "knowledge"]) {
      for (const [label, shift] of [
        ["匯入版較晚", 3_600_000],
        ["匯入版較早", -3_600_000],
      ]) {
        const shifted = JSON.parse(JSON.stringify(bundle));
        for (const row of shifted.tables[table])
          row.updated_at = new Date(Date.parse(row.updated_at) + shift).toISOString();
        for (const strategy of ["merge", "newer-wins"]) {
          const preview = b.previewProjectDataImport({ bundle: shifted, strategy });
          seen[`${table} ${label} ${strategy}`] = { ...summaryOf(preview), writesData: preview.writesData };
        }
      }
    }
    return seen;
  });
}

/** C -> A removed, A -> C live, then C is completed naming A: what the answer says and what is stored. */
function removedForwardLiveReverse() {
  return inWorld((world) => {
    const { store, projectId } = world.tracked();
    const a = world.finalize(store, {
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Order stakes."] },
    });
    const inProgress = { idempotencyKey: "c", verification: { status: "in_progress" } };
    const c = world.finalize(store, inProgress);
    const name = (id) => (id === c ? "C" : "A");
    const rows = () =>
      exportOf(store, projectId).tables.session_links.map(
        (row) =>
          `${name(row.session_id)}${name(row.related_session_id)} ${row.relation} ${row.removed_at ? "removed" : "live"}`,
      );
    world.tick();
    store.linkSessions({ sessionId: c, relatedSessionId: a, relation: "related", linked: true });
    world.tick();
    store.linkSessions({ sessionId: a, relatedSessionId: c, relation: "related", linked: true });
    const before = rows();
    world.tick();
    const answer = store.finalizeSession({
      projectRoot: world.root,
      idempotencyKey: "c",
      title: "Session c",
      summary: "Fictional summary for c.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
      parentSessionId: a,
    });
    // The answer has no list of links: a linked Session shows as its pending items under continuedOutstandingItems.
    return {
      outcome: answer.outcome,
      linkWarnings: answer.linkWarnings ?? [],
      continuedOutstandingItems: answer.continuedOutstandingItems?.total ?? 0,
      before,
      after: rows(),
    };
  });
}

/** Permanent deletion of a Session, then the file exported before it: as it was, and under another project id. */
function deletedThenImported(renamedFirst) {
  return inWorld((world) => {
    const { store, projectId } = world.tracked();
    const other = world.finalize(store);
    const sessionId = world.finalize(store, {
      workSummary: { outcomes: [], scope: [], decisions: ["Prune."], verification: [], nextSteps: ["Order stakes."] },
      changedFiles: ["src/frost.ts"],
      handoffContent: "# Handoff\n## Gotcha\nFictional frost.",
      parentSessionId: other,
    });
    store.attachEvidence({ sessionId, kind: "test", reference: "https://example.invalid/ci/1", summary: "CI passed" });
    ok(
      store.recordKnowledge({
        projectRoot: world.root,
        idempotencyKey: "k",
        sessionId,
        kind: "gotcha",
        title: "Frost",
        body: "Cover.",
      }),
      "knowledge_recorded",
    );
    const bundle = exportOf(store, projectId);
    world.tick();
    store.setSessionVoid({ sessionId, voided: true, reason: "Fictional mistake." });
    world.tick();
    const deleted = store.deleteSession(sessionId);
    const rows = () =>
      Object.fromEntries(
        Object.entries(exportOf(store, projectId).tables)
          .map(([table, list]) => [table, list.length])
          .filter(([, count]) => count > 0),
      );
    const afterDelete = rows();
    const again = (file) => {
      const preview = store.previewProjectDataImport({ bundle: file });
      let applied;
      try {
        applied = store.importProjectData({ bundle: file });
      } catch (error) {
        return { previewAdditions: preview.additions, refused: error.message };
      }
      return { ...summaryOf(applied), conflictDetails: conflictsOf(applied), rowsAfter: rows() };
    };
    const otherId = "00000000-0000-4000-8000-000000000001";
    const renamed = JSON.parse(JSON.stringify(bundle).replaceAll(projectId, otherId));
    const files = [
      ["換專案 ID 的檔", renamed],
      ["原檔", bundle],
    ];
    if (!renamedFirst) files.reverse();
    return { deleted: deleted.outcome, afterDelete, imports: files.map(([file, data]) => ({ file, ...again(data) })) };
  });
}

export function observations() {
  return {
    "只有 updated_at 不同時再匯入": onlyUpdatedAt(),
    "正向關聯已移除、反向仍在時收尾": removedForwardLiveReverse(),
    "永久刪除後再匯入：先原檔": deletedThenImported(false),
    "永久刪除後再匯入：先換專案 ID 的檔": deletedThenImported(true),
  };
}

if (isMainModule(import.meta)) console.log(JSON.stringify(observations(), undefined, 2));
