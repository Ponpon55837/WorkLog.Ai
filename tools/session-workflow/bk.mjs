// bk.mjs <live.sqlite> <copy.sqlite>: an online backup of the live database, read back and checked. Prints integrity_check.
// Kept at the top of S so handoff-pack.sh carries it (the earlier safe/bk.mjs was left out of the pack).
import { DatabaseSync, backup } from "node:sqlite";
import { chmodSync, rmSync } from "node:fs";
const [from, to] = process.argv.slice(2);
for (const end of ["", "-shm", "-wal"]) rmSync(to + end, { force: true });
const live = new DatabaseSync(from, { readOnly: true });
try { await backup(live, to); } finally { live.close(); }
chmodSync(to, 0o600);
const copy = new DatabaseSync(to, { readOnly: true });
try { console.log(copy.prepare("PRAGMA integrity_check").all()); } finally { copy.close(); }
// Reading a WAL database leaves these beside it; the copy is one file.
for (const end of ["-shm", "-wal"]) rmSync(to + end, { force: true });
