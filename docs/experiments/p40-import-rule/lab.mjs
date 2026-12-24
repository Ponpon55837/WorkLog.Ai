// The product with this round's edits under those of `../p40-version-vector/lab.mjs`. Nothing on disk changes: the edits
// are made as the files are loaded, and each names text that must occur exactly once, so a changed product stops here.
// This hook is registered first, so it sees the built files as they are and the other hook sees its output.
import { registerHooks } from "node:module";

const EDITS = {
  "/packages/storage/dist/project-data-transfer.js": [
    [
      "const tail = planKnowledgeTail(db, rows);",
      "const tail = globalThis.ruleHook ? globalThis.ruleHook.tail(db, rows, planKnowledgeTail, hydrateRow) : planKnowledgeTail(db, rows);",
    ],
    [
      'if (strategy !== "newer-wins" && !followsSession) {',
      'if (strategy !== "newer-wins" && !followsSession && !globalThis.ruleHook?.chosen(table, row)) {',
    ],
    [
      'if (strategy !== "newer-wins") {\n        addPlan("knowledge_pages", row, "skip");',
      'if (strategy !== "newer-wins" && !globalThis.ruleHook?.chosen("knowledge_pages", row)) {\n        addPlan("knowledge_pages", row, "skip");',
    ],
    [
      'const overruled = table === "outstanding_items" ? itemSets.overruled.get(id) : undefined;',
      'const overruled = globalThis.ruleHook?.overruled(table, id, itemSets.overruled, current, row) ?? (globalThis.ruleHook ? undefined : table === "outstanding_items" ? itemSets.overruled.get(id) : undefined);',
    ],
    ["if (!local?.verdict || importedVerdict)\n        return;", "$&\n    if (globalThis.ruleHook?.keptVerdict(current, row)) return;"],
    ["chosenCitations.push([table, id, chosen]);", "$&\n                globalThis.ruleHook?.citation(table, id, cited, chosen, current);"],
  ],
  "/packages/storage/dist/knowledge-service.js": [
    ['const heads = [...later].filter((id) => chain.get(id).status === "active");', 'const heads = [...later].filter((id) => chain.get(id).status === "active" && !globalThis.ruleHook?.noHead(id));'],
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

export const { lib, content, versions } = await import("../p40-version-vector/lab.mjs");
export const history = await import("../p40-version-vector/history.mjs");
export const cases = await import("../p40-version-vector/cases.mjs");
