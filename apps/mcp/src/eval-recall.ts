import { gateEntry } from "../../../plugins/work-intelligence/scripts/node-range.mjs";

// A thin shell: only built-ins and the Node.js gate are linked before the gate runs (see plugins/work-intelligence/scripts/node-range.mjs).
gateEntry(import.meta.url);
const { main } = await import("./eval-recall-main.js");
await main();
