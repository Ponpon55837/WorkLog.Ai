"""Wrong versions: each is the built module with one rule broken. python3 mutants.py <dist> <out dir>"""
import shutil, sys, os
dist, out = sys.argv[1], sys.argv[2]
B, I, F = "backup.js", "database-initialization.js", "foreign-key-violations.js"
SAME = "if (!isSingleFileDatabase(fd) || sha256Of(fd) !== hash)"
FOUND = "if (same !== undefined)"
KEEP = "const settled = { backup, unchanged: unchangedSinceBackup(db, before, reachedCommit) };"
M = {
 "same-by-size": [(B, SAME, "if (!isSingleFileDatabase(fd))")],
 "same-by-schema-version": [(B, "|| bytes !== size)", ")"), (B, SAME, 'if (!fileName.includes("-v47-"))')],
 "same-by-newest": [(B, "|| bytes !== size)", ")"), (B, SAME, "if (false)"), (B, 'assertHealthy(path, "The backup");\n', "\n")],
 "no-quick-check": [(B, 'assertHealthy(path, "The backup");\n', "\n")],
 "prune-without-commit": [(I, KEEP, KEEP + " keepBackup(backup);")],
 "prune-before-write": [(B, "    const beforePublish = (copy) => {\n", '    removeHeld(holdStale(databasePath, directory, "migration", MIGRATION_BACKUP_KEEP, lineageOf(db)));\n    const beforePublish = (copy) => {\n')],
 "discard-on-failure": [(I, KEEP, KEEP + " if (settled.unchanged) backup?.discard();")],
 "reused-is-ranked": [(B, "backup.fileName !== reused", "true")],
 "reused-room-k": [(B, '"migration", MIGRATION_BACKUP_KEEP - 1, lineageOf(db), undefined, error.fileName', '"migration", MIGRATION_BACKUP_KEEP, lineageOf(db), undefined, error.fileName')],
 "prune-ignores-lineage": [(B, "found === lineage && ", "")],
 "never-reuse": [(B, FOUND, "if (false)")],
 "copy-left-beside-the-reused": [(B, FOUND, 'if (same !== undefined) linkSync(copy, join(directory, same.replace("-v47-", "-v48-")));\n        if (same !== undefined)')],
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
