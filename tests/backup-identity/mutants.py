"""Wrong versions: each is the built module with one rule broken. python3 mutants.py <dist> <out dir>"""
import shutil, sys, os
dist, out = sys.argv[1], sys.argv[2]
B, I, F = "backup.js", "database-initialization.js", "foreign-key-violations.js"
SAME = "if (!isSingleFileDatabase(fd) || sha256Of(fd) !== hash)"
FOUND = "        if (same !== undefined)\n            discardStaged(staged);"
FIND = "same = findMigrationBackup(databasePath, directory, staged.file);"
KEEP = "const settled = settleFailedUpgrade(db, backup, before, unchangedSinceBackup(db, before, reachedCommit));"
# The check of a backup about to be used again; the count of the others checks too.
CHECKED = 'assertHealthy(path, "The backup");\n            if (namesHeldFile(path, fd))\n                return'
M = {
 "same-by-size": [(B, SAME, "if (!isSingleFileDatabase(fd))")],
 "same-by-schema-version": [(B, "|| bytes !== size)", ")"), (B, SAME, 'if (!fileName.includes("-v47-"))')],
 "same-by-newest": [(B, "|| bytes !== size)", ")"), (B, SAME, "if (false)"), (B, CHECKED, CHECKED[CHECKED.index("if"):])],
 "no-quick-check": [(B, CHECKED, CHECKED[CHECKED.index("if"):])],
 "prune-without-commit": [(I, KEEP, KEEP + " keepBackup(backup);")],
 "prune-before-write": [(B, "        " + FIND, '        removeHeld(holdStale(databasePath, directory, "migration", MIGRATION_BACKUP_KEEP, lineage));\n        ' + FIND)],
 "discard-on-failure": [(I, " || !backup.isSpare()", "")],
 "withdraw-never": [(I, "if (backup && unchanged) {", "if (false) {")],
 "withdraw-with-one-other": [(B, "if (others >= MIGRATION_BACKUP_KEEP)", "if (others >= 1)")],
 "withdraw-with-one-more": [(B, "if (others >= MIGRATION_BACKUP_KEEP)", "if (others > MIGRATION_BACKUP_KEEP)")],
 "withdraw-counts-damaged": [(B, CHECKED.replace("return", "others"), "if (namesHeldFile(path, fd))\n                others")],
 "withdraw-counts-other-databases": [(B, 'const { databasePath, directory, schemaVersion, lineage } = upgrade;', 'const { databasePath, directory, schemaVersion, lineage } = upgrade;\n    const holdOwnBackup = (path) => openSync(path, "r");')],
 "reused-taken-back": [(B, "pendingBackup(databasePath, reused, false), isSpare: () => false", "pendingBackup(databasePath, reused), isSpare: () => true")],
 "reused-is-ranked": [(B, "backup.fileName !== reused", "true")],
 "reused-room-k": [(B, "const room = MIGRATION_BACKUP_KEEP - 1;", "const room = MIGRATION_BACKUP_KEEP;")],
 "prune-ignores-lineage": [(B, "found === lineage && ", "")],
 "never-reuse": [(B, FIND, "same = undefined;")],
 "copy-left-beside-the-reused": [(B, FOUND, '        if (same !== undefined)\n            linkSync(staged.file, join(directory, same.replace("-v47-", "-v48-")));\n' + FOUND)],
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
