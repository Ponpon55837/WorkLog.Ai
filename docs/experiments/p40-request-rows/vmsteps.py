"""VM steps of each statement on each database that run-volume.mjs names on standard input, as JSON on standard output.

One progress-handler call is one virtual-machine step. Standard library only.
"""
import json
import sqlite3
import sys


def steps(case):
    connection = sqlite3.connect(f"file:{case['path']}?mode=ro", uri=True)
    count = [0]

    def tick():
        count[0] += 1
        return 0

    connection.execute("SELECT count(*) FROM sqlite_master").fetchall()
    connection.set_progress_handler(tick, 1)
    rows = connection.execute(case["sql"], case["args"]).fetchall()
    connection.set_progress_handler(None, 1)
    plan = [row[3] for row in connection.execute(f"EXPLAIN QUERY PLAN {case['sql']}", case["args"])]
    connection.close()
    return {"steps": count[0], "rows": len(rows), "plan": plan}


print(json.dumps({"sqlite": sqlite3.sqlite_version, "results": [steps(case) for case in json.load(sys.stdin)]}))
