import { gateHookEntry } from "../../../plugins/work-intelligence/scripts/node-range.mjs";

// A thin shell for the Claude hook: on an unsupported Node.js it answers the event itself and ends with 0; otherwise it runs the hook.
gateHookEntry(import.meta.url);
const { main } = await import("./finalize-reminder-main.js");
await main();
