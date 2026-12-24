// The built product with the version rule joined to its import. Nothing on disk changes: a module hook edits two files as
// they are loaded, and every edit names text that must occur exactly once, so a changed product stops the script.
//   dist/project-data-transfer.js   five calls to `globalThis.versionHook` (none is set: the product as it is)
//   p40-version-trigger/properties.mjs   exports the row changes of the last round, so they are not copied here
// Import only this file from a runner: a static import of the product elsewhere would load it before the hook.
import { registerHooks } from "node:module";

const EDITS = {
  "/packages/storage/dist/project-data-transfer.js": [
    ['const order = voidOrder === "update"', 'let order = voidOrder === "update"'],
    [
      '    if (order === "older" || (voidOrder',
      '    if (globalThis.versionHook) order = globalThis.versionHook.order(table, row, order);\n    if (order === "older" || (voidOrder',
    ],
    [
      "const importedRowIsNewer = laterTimestamp(current.updated_at, imported.updated_at);",
      "const importedRowIsNewer = globalThis.versionHook ? globalThis.versionHook.newerTitle(imported, laterTimestamp(current.updated_at, imported.updated_at)) : laterTimestamp(current.updated_at, imported.updated_at);",
    ],
    ["insertRow(table, entry.row, statement);", '$&\n globalThis.versionHook?.wrote(this.db, table, entry.row, "add");'],
    ["updateRow(table, entry.row, statement);", '$&\n globalThis.versionHook?.wrote(this.db, table, entry.row, "update");'],
    ["const preview = previewFromPlan(plan);\n            const importedAt", "globalThis.versionHook?.settle(this.db);\n            $&"],
  ],
  "/p40-version-trigger/properties.mjs": [
    ["let runs = 0;", "export { EDITS, operations, rowsOf, counterOf, traces, copyOf };\n$&"],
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
      source = source.replace(from, () => to.replace("$&", from));
    }
    return { ...loaded, source };
  },
});

export const lib = await import("../p40-version-trigger/lib.mjs");
export const properties = await import("../p40-version-trigger/properties.mjs");
export const content = await import("./content.mjs");
export const recorder = await import("./recorder.mjs");
export const versions = await import("./versions.mjs");
