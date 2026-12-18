import { gateEntry } from "../../../plugins/work-intelligence/scripts/node-range.mjs";

// A thin shell: only built-ins and the Node.js gate are linked before the gate runs (see plugins/work-intelligence/scripts/node-range.mjs).
gateEntry(import.meta.url);
const { main } = await import("./service-cli-main.js");
await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "服務命令失敗。");
  process.exitCode = 1;
});
