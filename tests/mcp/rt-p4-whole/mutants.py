"""The mistakes this red team planted where two changes of phase 4 meet, and which tests noticed each.

  python3 mutants.py check COPY [IDS]      whether each pattern stands once in the code of that copy
  python3 mutants.py existing COPY [IDS]   plants each in turn and runs the tests that were there before
  python3 mutants.py red-team COPY [IDS]   the same with the tests of this folder

COPY is a copy of the repository of its own, with its packages in place and built: product files are changed in it, one at
a time, and put back. Only one run may use a copy. IDS is a list as 01,04. A run stops at the first test that notices, so
the tests have to be green in the copy first. `existing` runs three whole suites for each.

The tests of before notice every one, 12 by one test alone (tests/storage/rt-p4-core/alike-items.test.ts, 3 computers).
Those of this folder notice 01, 02, 04, 05, 06, 08, 12, 14 and 15.
"""
import re
import subprocess
import sys
from pathlib import Path
from typing import NamedTuple

STORAGE = "packages/storage/src"
TRANSFER = f"{STORAGE}/project-data-transfer.ts"
CLOSING = f"{STORAGE}/query/closing-event.ts"
RED_TEAM = "tests/mcp/rt-p4-whole"
SUITES = {
    "packages/storage/vitest.config.ts": "tests/storage",
    "apps/mcp/vitest.config.ts": "tests/mcp",
    "apps/server/vitest.config.ts": "tests/server",
}


class Mutant(NamedTuple):
    id: str
    what: str
    file: str
    old: str
    new: str


MUTANTS = [
    Mutant("01", "a cleanup verdict whose evidence is voided still closes the item", CLOSING,
           '`NOT ${CLEANUP_STANDS_SQL("v")}`, "0")', '"0", "0")'),
    Mutant("02", "a decision is done on a closer that is voided", f"{STORAGE}/query/decision-follow-up.ts",
           "WHEN e.id IS NULL OR (${CLOSER_GONE_SQL}) THEN", "WHEN e.id IS NULL THEN"),
    Mutant("03", "an event of the side that lost says who closed the item", CLOSING,
           " AND newest.created_at <= i.updated_at", ""),
    Mutant("04", "the text of an item is searched by the old fold", f"{STORAGE}/outstanding-item-text.ts",
           '${holdsWordSql("i.text")}', "instr(LOWER(i.text), ?) > 0"),
    Mutant("05", "decisions are searched by the old fold", f"{STORAGE}/session-decision-list.ts",
           '...terms.map(() => holdsWordSql("d.text"))', '...terms.map(() => "instr(LOWER(d.text), ?) > 0")'),
    Mutant("06", "a file carries a version nobody can read as it is", f"{STORAGE}/project-data-export.ts",
           '? row : { ...row, vv: countedVersion("", newVersionAuthor()) }', "? row : row"),
    Mutant("07", "the answer of a person counts no change, so the other computer asks again", TRANSFER,
           "return taken || countsChoice(table, read, row)", "return countsChoice(table, read, row)"),
    Mutant("08", "the row that stays does not keep the counts it has seen", TRANSFER,
           "else if (version !== here.vv) this.joinedVersions", "else if (!version) this.joinedVersions"),
    Mutant("09", "a convention's mark stays on the text a file brought", TRANSFER,
           ": !markedThere && (full.title", ": markedThere && (full.title"),
    Mutant("10", "the total of the decisions leaves the state asked for out", f"{STORAGE}/session-decision-list.ts",
           "(filter.origin ?? origin) === origin && (filter.followUp ?? followUp?.state) === followUp?.state",
           "(filter.origin ?? origin) === origin"),
    Mutant("11", "a link to a project imported before is left behind", f"{STORAGE}/project-data-import-links.ts",
           "!others.has(id) || here.has(id)", "!others.has(id)"),
    Mutant("12", "an item only left out of a list stands before a person's status", TRANSFER,
           "const theirs = later || closedOnlyByList(mine, sent);", "const theirs = later;"),
    Mutant("13", "who may have written a text is not taken over by an import", TRANSFER,
           "      moveImportedMarks(this.db, before.keys());\n", ""),
    Mutant("14", "an item's version leaves the time out", f"{STORAGE}/outstanding-item-version.ts",
           "JSON.stringify([text, updatedAt])", "JSON.stringify([text])"),
    Mutant("15", "Knowledge of a voided Session has no mark", f"{STORAGE}/query/validity.ts",
           "CASE WHEN NOT ${SESSION_STANDS_SQL(alias)} THEN 'voided'", "CASE WHEN ${alias}.id IS NULL THEN 'voided'"),
]


def noticed(copy: Path, how: str) -> str:
    """The first test that failed, or nothing."""
    suites = {"apps/mcp/vitest.config.ts": RED_TEAM} if how == "red-team" else SUITES
    for config, tests in suites.items():
        command = ["npx", "vitest", "run", "--root", ".", "--config", config, "--bail", "1", tests]
        if how == "existing":
            command += ["--exclude", f"{RED_TEAM}/**"]
        done = subprocess.run(command, cwd=copy, capture_output=True, text=True)
        if done.returncode:
            said = re.sub(r"\x1b\[[0-9;]*m", "", done.stdout + done.stderr)
            failed = re.search(r"^\s*FAIL\s+(.+)$", said, re.M)
            return failed.group(1) if failed else f"no test named: {said[-300:]}"
    return ""


def main() -> None:
    how, copy = sys.argv[1], Path(sys.argv[2])
    ids = sys.argv[3].split(",") if len(sys.argv) > 3 else [mutant.id for mutant in MUTANTS]
    for mutant in MUTANTS:
        if mutant.id not in ids:
            continue
        path = copy / mutant.file
        code = path.read_text()
        if code.count(mutant.old) != 1:
            print(mutant.id, "PATTERN STANDS", code.count(mutant.old), "TIMES", flush=True)
            continue
        if how == "check":
            continue
        path.write_text(code.replace(mutant.old, mutant.new))
        try:
            by = noticed(copy, how)
        finally:
            path.write_text(code)
        print(f"{mutant.id} {mutant.what}: {'noticed by ' + by if by else 'MISSED'}", flush=True)


if __name__ == "__main__":
    main()
