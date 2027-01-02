"""VM steps of a timeline page under a hub of ineligible neighbours, at two sizes (#659).

Reads the manifest that timeline-links.mjs writes: for each group and size, the database and every
statement the page executed in Node (text, values, rows pulled, the plan Node's SQLite chose). It replays the page in
one read transaction, the three writes of the page's anchor list included, pulling the same rows, and counts the
virtual-machine steps through the progress handler (one call per step). The relations it checks (review F3b 1.6, C):

1. the larger size costs no more than the smaller one plus one link row (the cost of one row is measured: the steps of
   pulling one more row from the page's link reads at the smaller size);
2. filling the anchor list costs the same at both sizes, and twice the anchors cost at most twice the steps;
3. every anchored link read plans an outer `SCAN a`, an inner `_walk` index, and no temporary B-tree, as in Node.

Both SQLite versions are printed. Exits 1 on any failure. Standard library only.
"""
import json
import sqlite3
import sys

LINKS = "session_links l"
# The exact totals of the range visit every Session in it: their cost is a formula of scale-answer-costs.json.
TOTALS = "SELECT date, COUNT(*) AS sessions"
ANCHOR_WRITES = ("CREATE TEMP TABLE", "DELETE FROM temp.", "INSERT INTO temp.")
PLANNED = ("SELECT", "WITH", "INSERT", "DELETE")


def is_anchor_write(sql):
    return sql.lstrip().startswith(ANCHOR_WRITES)


def replay(case, extra=0, plans=None):
    """Steps of the page, of its link reads and of its anchor writes; `extra` more rows from the first open link read.

    With `plans`, records Python's plan for each planned statement at the point it runs, and counts nothing."""
    connection = sqlite3.connect(f"file:{case['path']}?mode=ro", uri=True, isolation_level=None)
    count = [0]

    def tick():
        count[0] += 1
        return 0

    if plans is None:
        connection.set_progress_handler(tick, 1)
    total = links = fill = 0
    connection.execute("BEGIN")
    for execution in case["executions"]:
        sql = execution["sql"]
        if plans is not None and sql.lstrip().upper().startswith(PLANNED):
            plans.append([row[3] for row in connection.execute(f"EXPLAIN QUERY PLAN {sql}", execution["args"])])
        elif plans is not None:
            plans.append([])
        before = count[0]
        cursor = connection.execute(sql, execution["args"])
        pulled = execution["pulled"]
        if LINKS in sql and extra > 0 and not execution["all"]:
            pulled += extra
            extra = 0
        if execution["all"] and pulled == execution["pulled"]:
            cursor.fetchall()
        else:
            for _ in range(pulled):
                cursor.fetchone()
        cursor.close()
        used = count[0] - before
        if not " ".join(sql.split()).startswith(TOTALS):
            total += used
        if LINKS in sql:
            links += used
        if is_anchor_write(sql):
            fill += used
    connection.execute("ROLLBACK")
    connection.close()
    return total, links, fill


def plan_failures(case):
    plans = []
    replay(case, plans=plans)
    failures = []
    for execution, python_plan in zip(case["executions"], plans):
        sql = execution["sql"]
        label = f"{case['group']} {case['size']}: {sql.split(chr(10))[0][:80]}"
        if python_plan != execution["plan"]:
            failures.append(f"plans differ for {label}\n  node:   {execution['plan']}\n  python: {python_plan}")
        if "a CROSS JOIN session_links l" in sql:
            if (
                not python_plan
                or not python_plan[0].startswith("SCAN a")
                or not any("_walk" in step for step in python_plan)
                or any("TEMP B-TREE" in step for step in python_plan)
            ):
                failures.append(f"an anchored link read is not SCAN a, then a _walk index, without a B-tree: {label}")
    return failures


def fill_steps(anchors):
    """Steps of the anchor list's three writes for `anchors` entries, in memory, as the page runs them."""
    case = next(iter(MANIFEST["cases"]))
    writes = [execution["sql"] for execution in case["executions"] if is_anchor_write(execution["sql"])]
    connection = sqlite3.connect(":memory:", isolation_level=None)
    count = [0]

    def tick():
        count[0] += 1
        return 0

    connection.execute("BEGIN")
    connection.set_progress_handler(tick, 1)
    entries = json.dumps([[f"session-{index:08d}", index % 3] for index in range(anchors)])
    for sql in writes:
        connection.execute(sql, (entries,) if "?" in sql else ()).fetchall()
    connection.close()
    return count[0]


def main():
    print(f"Python sqlite3 {sqlite3.sqlite_version}; Node plans from the manifest")
    failed = False
    for case in MANIFEST["cases"]:
        for failure in plan_failures(case):
            print(f"FAIL: {failure}")
            failed = True
    for group in MANIFEST["groups"]:
        cases = {case["size"]: case for case in MANIFEST["cases"] if case["group"] == group}
        measured = {size: replay(case) for size, case in cases.items()}
        small, large = MANIFEST["sizes"]
        one_row = replay(cases[small], extra=1)[0] - measured[small][0]
        link_executions = sum(1 for execution in cases[small]["executions"] if LINKS in execution["sql"])
        for size in MANIFEST["sizes"]:
            total, links, fill = measured[size]
            print(
                f"{group}: {size} neighbours: {total} VM steps for the page, {links} in {link_executions}"
                f" link reads, {fill} to fill the anchor list"
            )
        print(f"{group}: one more link row: {one_row} VM steps")
        if measured[large][0] >= measured[small][0] + max(one_row, 1):
            print(f"FAIL: {group}: the page at the larger size reads more than the rows it returns")
            failed = True
        if measured[large][2] != measured[small][2]:
            print(f"FAIL: {group}: filling the anchor list costs more with more history")
            failed = True
    for anchors in (20, 100, 500):
        single, double = fill_steps(anchors), fill_steps(2 * anchors)
        print(f"anchor list of {anchors} and {2 * anchors}: {single} and {double} VM steps to fill")
        if double > 2 * single:
            print(f"FAIL: twice the anchors cost more than twice the steps to fill ({anchors})")
            failed = True
    if failed:
        return 1
    print("ok: a page's steps, its anchor list's included, do not grow with ineligible neighbours")
    return 0


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as handle:
        MANIFEST = json.load(handle)
    sys.exit(main())
