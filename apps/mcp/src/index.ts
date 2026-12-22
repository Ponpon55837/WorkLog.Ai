import { gateEntry } from "../../../plugins/work-intelligence/scripts/node-range.mjs";

// A thin shell: only built-ins and the Node.js gate are linked before the gate runs (see plugins/work-intelligence/scripts/node-range.mjs).
gateEntry(import.meta.url);
// The build writes its identity into these two constants (scripts/runtime-build-finalizer.mjs); the real entry takes them from here.
const MCP_BUILD_DIST_HASH = "__WORK_INTELLIGENCE_BUILD_HASH__";
const MCP_BUILD_COMPATIBILITY_ID = "__WORK_INTELLIGENCE_COMPATIBILITY__";
const { main } = await import("./index-main.js");
await main({ distHash: MCP_BUILD_DIST_HASH, compatibilityId: MCP_BUILD_COMPATIBILITY_ID });
