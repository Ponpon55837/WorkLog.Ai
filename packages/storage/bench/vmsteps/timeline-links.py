"""VM steps of a timeline page under a hub of ineligible neighbours, at two sizes (#659 scale goal 7).

Reads the manifest that timeline-links.mjs writes: for each group and size, the database and every statement the first
page executed in Node (text, values, rows pulled) with its Node query plan. It replays the page in one read transaction,
pulling the same rows, and counts the virtual-machine steps through the progress handler (one call per step). The cost
of one row is measured, not set: the steps of pulling one more row from the page's link reads at the smaller size. The
larger size may cost no more than the smaller one plus that row. A plan that differs from Node's fails too, since the
steps would then measure another plan; both SQLite versions are printed. Exits 1 on any failure. Standard library only.
"""
import json
import sqlite3
import sys

LINKS = "session_links l"


def replay(case, extra=0):
    """Total steps of the page and of its link reads; `extra` more rows from the first link read that has them."""
    connection = sqlite3.connect(f"file:{case['path']}?mode=ro", uri=True)
    count = [0]

    def tick():
        count[0] += 1
        return 0

    connection.set_progress_handler(tick, 1)
    total = links = 0
    connection.execute("BEGIN")
    for execution in case["executions"]:
        before = count[0]
        cursor = connection.execute(execution["sql"], execution["args"])
        pulled = execution["pulled"]
        if LINKS in execution["sql"] and extra > 0 and not execution["all"]:
            pulled += extra
            extra = 0
        if execution["all"] and pulled == execution["pulled"]:
            cursor.fetchall()
        else:
            for _ in range(pulled):
                cursor.fetchone()
        cursor.close()
        used = count[0] - before
        total += used
        if LINKS in execution["sql"]:
            links += used
    connection.close()
    return total, links


def plan_differences(case):
    connection = sqlite3.connect(f"file:{case['path']}?mode=ro", uri=True)
    differences = []
    for sql, node_plan in case["plans"].items():
        args = next(execution["args"] for execution in case["executions"] if execution["sql"] == sql)
        python_plan = [row[3] for row in connection.execute(f"EXPLAIN QUERY PLAN {sql}", args)]
        if python_plan != node_plan:
            differences.append((sql.split("\n")[0][:80], node_plan, python_plan))
    connection.close()
    return differences


def main():
    with open(sys.argv[1], encoding="utf-8") as handle:
        manifest = json.load(handle)
    print(f"Python sqlite3 {sqlite3.sqlite_version}; Node plans from the manifest")
    failed = False
    for case in manifest["cases"]:
        for statement, node_plan, python_plan in plan_differences(case):
            print(f"FAIL: {case['group']} {case['size']}: plans differ for {statement}")
            print(f"  node:   {node_plan}")
            print(f"  python: {python_plan}")
            failed = True
    for group in manifest["groups"]:
        small, large = [case for case in manifest["cases"] if case["group"] == group]
        measured = {case["size"]: replay(case) for case in (small, large)}
        one_row = replay(small, extra=1)[0] - measured[small["size"]][0]
        link_executions = sum(1 for execution in small["executions"] if LINKS in execution["sql"])
        for size, (total, links) in measured.items():
            print(f"{group}: {size} neighbours: {total} VM steps for the page, {links} in {link_executions} link reads")
        print(f"{group}: one more link row: {one_row} VM steps")
        if measured[large["size"]][0] >= measured[small["size"]][0] + max(one_row, 1):
            print(f"FAIL: {group}: the page at the larger size reads more than the rows it returns")
            failed = True
    if failed:
        return 1
    print("ok: a page's steps do not grow with ineligible neighbours")
    return 0


if __name__ == "__main__":
    sys.exit(main())
