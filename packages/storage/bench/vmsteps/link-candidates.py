"""VM steps of the Session-link reads (the links page and the related read) at two sizes (review MF1-b, plan A2.3).

Reads the manifest that link-candidates.mjs writes: the production statement text, the rows a page pulls, and one
database per size. For each it pulls the rows lazily and counts the virtual-machine steps through the progress handler
(one call per step). The statement reads only index entries it returns, so the larger size may cost no more than the
smaller one plus less than one further row; the cost of one row is measured, not set: the steps of pulling one more row
at the smaller size. Exits 1 when the larger size costs more. Standard library only.
"""
import json
import sqlite3
import sys


def steps(path, sql, ranges, hub, pulled):
    connection = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    count = [0]

    def tick():
        count[0] += 1
        return 0

    connection.set_progress_handler(tick, 1)
    cursor = connection.execute(sql, (hub, 0) * ranges)
    for _ in range(pulled):
        cursor.fetchone()
    connection.close()
    return count[0]


def main():
    with open(sys.argv[1], encoding="utf-8") as handle:
        manifest = json.load(handle)
    pulled = manifest["pulled"]
    small, large = manifest["cases"]
    failed = False
    for read in manifest["reads"]:
        sql, ranges = read["sql"], read["ranges"]
        measured = {case["paused"]: steps(case["path"], sql, ranges, case["hub"], pulled) for case in manifest["cases"]}
        one_row = steps(small["path"], sql, ranges, small["hub"], pulled + 1) - measured[small["paused"]]
        for paused, count in measured.items():
            print(f"{read['name']}: paused {paused}: {count} VM steps for {pulled} rows")
        print(f"{read['name']}: one more row: {one_row} VM steps")
        if measured[large["paused"]] >= measured[small["paused"]] + one_row:
            print(f"FAIL: the {read['name']} read at the larger size reads more than the rows it returns")
            failed = True
    if failed:
        return 1
    print("ok: steps do not grow with ineligible links")
    return 0


if __name__ == "__main__":
    sys.exit(main())
