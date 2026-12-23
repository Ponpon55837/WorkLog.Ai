import { gateEntry } from "../../../plugins/work-intelligence/scripts/node-range.mjs";

// A thin shell: only built-ins and the Node.js gate are linked before the gate runs (see plugins/work-intelligence/scripts/node-range.mjs).
gateEntry(import.meta.url);
const { runDatabaseProcess } = await import("./cli-core.js");
await runDatabaseProcess();
