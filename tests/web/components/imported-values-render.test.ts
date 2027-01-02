// @vitest-environment node
import { createPinia } from "pinia";
import { PiniaColada } from "@pinia/colada";
import { createSSRApp, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../../packages/core/src/index.js";
import ChangedFileList from "../../../apps/web/src/components/domain/ChangedFileList.vue";
import KnowledgeReader from "../../../apps/web/src/components/domain/KnowledgeReader.vue";
import SessionRow from "../../../apps/web/src/components/domain/SessionRow.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { edgeEdits, rowsAfterImport, seededExport, type RowEdit } from "../../helpers/imported-rows.mjs";

// The read of the source Session needs a server; these tests are about the rows themselves.
vi.mock("../../../apps/web/src/composables/useSessionBrief", async () => {
  const { ref } = await import("vue");
  return { useSessionBrief: () => ({ session: ref(undefined), detail: ref(undefined), failed: ref(false) }) };
});

// #659: a row shows whatever an import takes, a name its tables do not have included. Synthetic data only.

/** Names no table of the web has, those of a prototype's keys among them. */
const NAMES = ["partial", "toString", "constructor", "__proto__"];
const FILE = "src/a.ts";
const AT = "2026-09-20T00:00:00.000Z";

const named = NAMES.flatMap((name): RowEdit[] => [
  {
    table: "sessions" as const,
    values: {
      verification_json: JSON.stringify({ status: name, gaps: [] }),
      changed_files_json: JSON.stringify([FILE]),
      changed_files_provenance_json: JSON.stringify([{ path: FILE, sources: [name] }]),
      changed_file_changes_json: JSON.stringify([{ path: FILE, status: name }]),
    },
  },
  {
    table: "knowledge" as const,
    values: { convention_withdrawal_json: JSON.stringify({ at: AT, by: name, reason: name }) },
  },
]);

let world: ProjectDataExport;

beforeAll(async () => {
  await loadCatalog(locale.value);
  world = seededExport();
});

function render(component: Component, props: Record<string, unknown>): Promise<string> {
  const app = createSSRApp({ render: () => h(component, props) });
  app.use(createPinia());
  app.use(PiniaColada);
  app.use(
    createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", component: {} },
        { name: "knowledge", path: "/knowledge/:tab?", component: {} },
        { name: "sessions", path: "/sessions/:tab?", component: {} },
      ],
    }),
  );
  return renderToString(app);
}

/** Every row of the three kinds after an import of the world with `edit` applied. */
async function renderRows(edit: RowEdit): Promise<string> {
  const { sessions, knowledge } = rowsAfterImport(world, edit);
  if (sessions.length === 0 || knowledge.length === 0) throw new Error("Expected the Sessions and the Knowledge");
  const pages = await Promise.all([
    ...sessions.flatMap((session) => [render(SessionRow, { session }), render(ChangedFileList, { session })]),
    ...knowledge.map((item) =>
      render(KnowledgeReader, { item, position: 1, total: 1, hasPrevious: false, hasNext: false }),
    ),
  ]);
  return pages.join("\n");
}

describe("the rows of an imported file", () => {
  it.each(named)(
    "show a name no table has as unknown, and a state no version wrote as unreadable: $table $values",
    async (edit) => {
      const html = await renderRows(edit);
      expect(html).not.toMatch(/\[object |function |native code/);
      expect(html).toContain(t("common.unknown"));
      if (edit.table === "sessions") expect(html).toContain(t("status.unreadable"));
    },
  );

  it.each(edgeEdits())("render: $table $values", async (edit) => {
    await expect(renderRows(edit)).resolves.not.toMatch(/\[object |function |native code/);
  });
});
