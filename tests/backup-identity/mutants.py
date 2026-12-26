"""Wrong versions of the prototype: each is the built module with one rule broken. python3 mutants.py <dist> <out dir>"""
import shutil, sys, os
dist, out = sys.argv[1], sys.argv[2]
B, S, I, F = "backup.js", "backup-source.js", "database-initialization.js", "foreign-key-violations.js"
SEAL = 'return "source" in seal && seal.source === source && seal.pages === hashFile(fd, seal.length);'
KEEP = "const settled = { backup, unchanged: unchangedSinceBackup(db, before, reachedCommit) };"
M = {
 "no-hash-compare": [(S, SEAL, "return \"source\" in seal && seal.pages === hashFile(fd, seal.length);")],
 "no-page-hash": [(S, SEAL, "return \"source\" in seal && seal.source === source;")],
 "no-quick-check": [(B, 'assertHealthy(path, "The backup");\n', "\n")],
 "no-quick-check-no-page-hash": [(B, 'assertHealthy(path, "The backup");\n', "\n"), (S, SEAL, "return \"source\" in seal && seal.source === source;")],
 "prune-without-commit": [(I, KEEP, KEEP + " keepBackup(backup);")],
 "prune-before-write": [(B, "if (state?.reuse !== undefined)\n", 'removeHeld(holdStale(databasePath, options.directory ?? defaultBackupDirectory(databasePath), "migration", MIGRATION_BACKUP_KEEP, lineageOf(db)));\n    if (state?.reuse !== undefined)\n')],
 "discard-on-failure": [(I, KEEP, KEEP + " if (settled.unchanged) backup?.discard();")],
 "reused-is-ranked": [(B, "backup.fileName !== reused", "true")],
 "reused-room-k": [(B, '"migration", MIGRATION_BACKUP_KEEP - 1, lineageOf(db), undefined, fileName', '"migration", MIGRATION_BACKUP_KEEP, lineageOf(db), undefined, fileName')],
 "prune-ignores-lineage": [(B, "found === lineage && ", "")],
 "identity-by-size": [(S, 'return createHash("sha256").update(db.serialize()).digest("hex");', 'return createHash("sha256").update(String(db.serialize().length)).digest("hex");')],
 "identity-of-main-file": [(S, 'return createHash("sha256").update(db.serialize()).digest("hex");', 'return createHash("sha256").update(readFileSync(db.location())).digest("hex");'), (S, "from \"node:fs\";", 'from "node:fs"; import { readFileSync } from "node:fs";')],
 "nameless-must-pass": [(S, 'return createHash("sha256").update(db.serialize()).digest("hex");', 'return undefined;')],
 "nameless-always-publishes": [(S, 'return createHash("sha256").update(db.serialize()).digest("hex");', 'return undefined;'), (S, 'return sealOf(right).length === length && ', 'return false && ')],
 "never-reuse": [(I, "findReusableBackup(databasePath, source, directory)", "undefined")],
 "violations-by-count": [(B, "addsNoViolation(before, after)", "(countViolations(after) <= countViolations(before))")],
 "violations-must-be-none": [(B, "addsNoViolation(before, after)", "(after.size === 0)")],
 "violations-not-checked": [(B, "addsNoViolation(before, after)", "true")],
 "violations-by-rowid": [(F, "export function foreignKeyViolations(db) {", 'export function foreignKeyViolations(db) {\n const m = new Map(); for (const r of db.prepare("PRAGMA foreign_key_check").all()) { const k = `${r.table} ${r.rowid} ${r.parent} ${r.fkid}`; m.set(k, (m.get(k) ?? 0) + 1); } return m;\n')],
 "violations-without-row-key": [(F, "\"'|'\", ...key", "\"'|'\"")],
}
for name, edits in M.items():
    target = os.path.join(out, "dist-" + name)
    shutil.rmtree(target, ignore_errors=True); shutil.copytree(dist, target)
    for file, old, new in edits:
        path = os.path.join(target, file); text = open(path).read()
        assert text.count(old) == 1, (name, file, text.count(old))
        open(path, "w").write(text.replace(old, new))
print(" ".join(M))
