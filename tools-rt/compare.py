"""compare.py <out-dir A> <out-dir B>: cell by cell, then test by test. Exit 1 on any difference or a missing file."""
import json
import os
import sys

SUITES = ("storage", "server", "mcp")


def load(folder):
    cells, tests, missing = {}, {}, []
    for suite in SUITES:
        path = os.path.join(folder, suite + ".jsonl")
        if not os.path.exists(path):
            missing.append(path)
            continue
        with open(path, encoding="utf-8") as lines:
            for line in lines:
                cell = json.loads(line)
                key = (suite, cell["column"], cell["damage"], cell["row"], cell["entry"])
                cells.setdefault(key, []).append(cell.get("result", "<no row can hold it>"))
        path = os.path.join(folder, suite + ".json")
        if not os.path.exists(path):
            missing.append(path)
            continue
        with open(path, encoding="utf-8") as report:
            for one in json.load(report)["testResults"]:
                for test in one["assertionResults"]:
                    tests.setdefault((suite, os.path.basename(one["name"]), test["fullName"]), []).append(test["status"])
    return *({key: sorted(found) for key, found in one.items()} for one in (cells, tests)), missing


(a, ta, ma), (b, tb, mb) = load(sys.argv[1]), load(sys.argv[2])
bad = ma + mb
for path in bad:
    print("MISSING", path)
for name, x, y in (("cells", a, b), ("tests", ta, tb)):
    alone = x.keys() ^ y.keys()
    differ = [key for key in x.keys() & y.keys() if x[key] != y[key]]
    print(name, *(sum(map(len, side.values())) for side in (x, y)), "| only in one:", len(alone), "| differ:", len(differ))
    for key in sorted(alone):
        print("  ONLY IN", "A" if key in x else "B", key)
    for key in sorted(differ):
        print("  DIFFER", key, x[key], y[key])
    bad = bad or alone or differ
for name, cells in (("A", a), ("B", b)):
    wrong = {key: found for key, found in cells.items() if any(r and r[0] != "<" for r in found)}
    print("wrong in", name, len(wrong))
    for key in sorted(wrong):
        print("  ", key, wrong[key])
sys.exit(1 if bad else 0)
