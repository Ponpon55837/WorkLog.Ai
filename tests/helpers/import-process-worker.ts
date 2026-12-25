// A process of its own that imports and ends without ever running a projection slice.
//   finish <database> <bundle.json> <bundle|stream>  imports and exits without closing the store
//   kill   <database> <bundle.json> <bundle|stream>  kills itself inside the import, after its last Session row
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readProjectDataImportBytes, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const [mode, databasePath, bundlePath, path] = process.argv.slice(2) as [string, string, string, string];
const bundle = JSON.parse(readFileSync(bundlePath, "utf8"));
const store = new WorkIntelligenceStore(databasePath);
if (mode === "kill") {
  const db = store.databaseHandle;
  const held = db.prepare("SELECT COUNT(*) AS n FROM sessions").get()!.n as number;
  db.function("die_here", () => void process.kill(process.pid, "SIGKILL"));
  db.exec(`CREATE TEMP TRIGGER die_in_import AFTER INSERT ON sessions
    WHEN (SELECT COUNT(*) FROM sessions) = ${held + bundle.tables.sessions.length}
    BEGIN SELECT die_here(); END`);
}
store.importProjectData(
  path === "bundle"
    ? { bundle }
    : readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle })), {
        envelope: "request",
        spillPath: join(dirname(bundlePath), "import.spill"),
      }),
);
process.exit(0);
