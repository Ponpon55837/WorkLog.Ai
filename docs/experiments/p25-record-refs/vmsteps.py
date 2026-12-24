"""Virtual-machine steps of each statement in a JSON list of {path, name, statements: [[sql, args], ...]}: one call of
the progress handler per step. Everything runs in one transaction that is rolled back. Standard library only."""
import json
import sqlite3
import sys

out = []
for case in json.load(open(sys.argv[1])):
    db = sqlite3.connect(case["path"], isolation_level=None)
    steps = [0]

    def tick():
        steps[0] += 1
        return 0

    db.execute("SELECT COUNT(*) FROM sqlite_schema").fetchall()  # Reading the schema is no part of a statement.
    db.execute("BEGIN")
    db.set_progress_handler(tick, 1)
    rows = 0
    for sql, args in case["statements"]:
        if args and isinstance(args[0], dict):
            args = {key.lstrip(":@$"): value for key, value in args[0].items()}
        rows += len(db.execute(sql, args).fetchall())
    db.set_progress_handler(None, 0)
    db.execute("ROLLBACK")
    plan = []
    for sql, args in case["statements"][: case.get("plans", 0)]:
        plan += [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + sql, args)]
    out.append({"name": case["name"], "steps": steps[0], "rows": rows, "plan": plan})
print(json.dumps({"sqlite": sqlite3.sqlite_version, "cases": out}))
