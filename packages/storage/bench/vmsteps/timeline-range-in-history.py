"""VM steps of each read of a timeline month in a long history (#659, review F3b 2.3), by N and statistics state.

Reads the manifest that timeline-range-in-history.mjs writes: for each N (Sessions completed after the range) and
statistics state, the database and every statement the first and the next page executed in Node (text, values, rows
pulled). It replays each page in one read transaction, pulling the same rows, and counts the virtual-machine steps of
each read through the progress handler (one call per step). The phase 1 relations it checks:

2. the bounded reads (the next page's Session source, the day buckets, the cursor Session's lookup) cost at N = 20,000
   no more than 1.1 times what they cost at N = 1,000, in both states;
3. the two reads that grow today (the first page's Session source, `completedAfterRange`) cost no more than their cost
   at N = 0 plus 7 steps for each Session after the range, and where they grow (N > 0) the two states are within 1% of
   each other. A row costs 7.0 steps to reach, check and reject (SQLite 3.53.1): the rule asks only whether the
   Session started before the range's end, `started_at < E OR completed_at < E` (query/validity.ts,
   STARTED_BEFORE_SQL), which costs what the `COALESCE` it replaced cost; computing the effective start with a `CASE`
   cost 8.7 (red team timeline2, L1). A second bound on the same column, or a plan that reads each row twice, costs
   tens of steps a row and fails this.

Phase 3 replaces 3 with the bounded rule of 2 (1.2 times) and removes the known-violation notes. The node side checks 1
(the pages). Exits 1 on any failure. Standard library only.
"""
import json
import re
import sqlite3
import sys

READS = [
    ("cursor Session", "next", r"WHERE s\.walk_seq = \?"),
    ("day buckets", "first", r"FROM json_each\(\?\) day"),
    ("completedAfterRange", "first", r"^\s*SELECT COUNT\(\*\) AS sessions"),
    ("Session source, first page", "first", r"AS source, 3 AS source_rank"),
    ("Session source, next page", "next", r"AS source, 3 AS source_rank"),
]
BOUNDED = ("cursor Session", "day buckets", "Session source, next page")
GROWING = ("completedAfterRange", "Session source, first page")
PER_ROW = 7


def replay(case):
    """Steps of each named read of the case's two pages."""
    steps = {name: 0 for name, _, _ in READS}
    for page in ("first", "next"):
        connection = sqlite3.connect(f"file:{case['path']}?mode=ro", uri=True, isolation_level=None)
        count = [0]

        def tick():
            count[0] += 1
            return 0

        connection.set_progress_handler(tick, 1)
        connection.execute("BEGIN")
        for execution in case[page]:
            before = count[0]
            cursor = connection.execute(execution["sql"], execution["args"])
            if execution["all"]:
                cursor.fetchall()
            else:
                for _ in range(execution["pulled"]):
                    cursor.fetchone()
            cursor.close()
            for name, where, pattern in READS:
                if where == page and re.search(pattern, execution["sql"]):
                    steps[name] += count[0] - before
                    break
        connection.execute("ROLLBACK")
        connection.close()
    return steps


def main():
    with open(sys.argv[1], encoding="utf-8") as handle:
        manifest = json.load(handle)
    print(f"Python sqlite3 {sqlite3.sqlite_version}")
    measured = {(case["size"], case["state"]): replay(case) for case in manifest["cases"]}
    for name, _, _ in READS:
        cells = " ".join(
            f"{measured[(size, state)][name]:>8}" for size in manifest["sizes"] for state in manifest["states"]
        )
        print(f"{name:28} {cells}   (N {', '.join(str(size) for size in manifest['sizes'])}; none, analyzed each)")
    failed = False
    base, small, large = manifest["sizes"]
    for state in manifest["states"]:
        for name in BOUNDED:
            if measured[(large, state)][name] > 1.1 * measured[(small, state)][name]:
                print(f"FAIL: {name}, {state}: grows with the Sessions after the range")
                failed = True
        for name in GROWING:
            for size in (small, large):
                cap = measured[(base, state)][name] + PER_ROW * size
                if measured[(size, state)][name] > cap:
                    print(f"FAIL: {name}, {state}, N {size}: {measured[(size, state)][name]} steps, over {cap}")
                    failed = True
    for size in (small, large):
        for name in GROWING:
            none, analyzed = (measured[(size, state)][name] for state in manifest["states"])
            if abs(none - analyzed) > 0.01 * min(none, analyzed):
                print(f"FAIL: {name}, N {size}: the statistics states differ by more than 1% ({none} and {analyzed})")
                failed = True
    for name in GROWING:
        for state in manifest["states"]:
            per_row = (measured[(large, state)][name] - measured[(base, state)][name]) / large
            print(f"{name}, {state}: {per_row:.2f} steps for each Session after the range")
    if failed:
        return 1
    print("ok: the bounded reads do not grow; the two known to grow stay within their phase 1 ceiling")
    return 0


if __name__ == "__main__":
    sys.exit(main())
