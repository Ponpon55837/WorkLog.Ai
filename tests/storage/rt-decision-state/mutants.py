"""The mistakes the red team of #747 planted in the product, and which test noticed each.

  python3 mutants.py check WORKTREE [IDS]      whether each pattern stands once in the code of that worktree
  python3 mutants.py existing WORKTREE [IDS]   plants each in turn and runs the tests the feature came with
  python3 mutants.py red-team WORKTREE [IDS]   the same with the tests of this folder
  python3 mutants.py wider WORKTREE [IDS]      the same with seven more files of the import and the versions

IDS is a list as 03,12,37. WORKTREE is a git worktree of its own with its packages in place: product files are changed
in it, one at a time, and put back. Only one run may use a worktree. An `it.fails` test that starts to pass counts as
noticed too. The results below are records: `existing` and `red_team` are "missed", None for not run, or the number of
failures with the names of the first two (a name listed once can stand for both).

FIRST was planted in 6e5ed61a3, with the red team tests of a65ba160e (01, 04, 05 and 07: a draft of them shortly
before); only what the existing tests missed was given to the red team tests, and the seven wider files missed all ten
of those as well. SECOND was planted in 820f5339e, the product of a9b6c8058, and holds the fix of H1. THIRD was planted
in e688ef71c and holds the fixes of M1, M2 and M4; 58 to 61 are older ones in the words of the newer code. Where a fix
rewrote a line, an older pattern no longer stands; `check` tells which.

01, 03, 04, 07, 19, 20, 35, 36, 37 and 39 were planted in e688ef71c again. Each was noticed there: 01, 03 and 07 by the
red team tests, the others by the existing ones.
"""
import os
import re
import subprocess
import sys
from typing import NamedTuple, Union

FIRST, SECOND, THIRD = "6e5ed61a3", "820f5339e", "e688ef71c"
Seen = Union[str, None, tuple]


class Mutant(NamedTuple):
    id: str
    planted_in: str
    what: str
    file: str
    old: str
    new: str
    existing: Seen
    red_team: Seen


# 24 was never planted: its pattern does not stand in the code of either commit.
MUTANTS = [
    Mutant('01', FIRST, 'item of another Session counts as its own',
           'packages/storage/src/query/decision-follow-up.ts',
           'ON i.id = part.value AND i.source_session_id = ${d}.session_id',
           'ON i.id = part.value',
           existing="missed", red_team=(1, ['import.test.ts: does not read an item of another Session as its own'])),
    Mutant('02', FIRST, 'deleted closer is not seen',
           'packages/storage/src/query/decision-follow-up.ts',
           '(a.id IS NULL OR a.voided_at IS NOT NULL)',
           'a.voided_at IS NOT NULL',
           existing=(1, ['decision-follow-up.test.ts: is not known to be done once the Session that closed it is voided or deleted']), red_team=None),
    Mutant('03', FIRST, 'event later than the row counts',
           'packages/storage/src/query/decision-follow-up.ts',
           ' AND latest.created_at <= i.updated_at',
           '',
           existing="missed", red_team=(1, ["import.test.ts: is closed by whom the side that stays says, whatever the file's later event says"])),
    Mutant('04', FIRST, 'last event of any status',
           'packages/storage/src/query/decision-follow-up.ts',
           'latest.to_status = i.status AND ',
           '',
           existing="missed", red_team="missed"),
    Mutant('05', FIRST, 'leaving after a verdict by hand reads as dropped',
           'packages/storage/src/query/decision-follow-up.ts',
           '"i.retired_at IS i.updated_at"',
           '"i.retired_at IS NOT NULL"',
           existing="missed", red_team=(2, ['import.test.ts: does not read as one nobody needs after an import wrote it again', 'histories.test.ts: read as they were told'])),
    Mutant('06', FIRST, 'rule hides an item closed as not needed',
           'packages/storage/src/query/decision-follow-up.ts',
           'WHEN ${largest} > ${LEVEL.closed} THEN',
           'WHEN ${largest} > ${LEVEL.notNeeded} THEN',
           existing=(1, ['decision-follow-up-model.test.ts: agrees after every step, part 0']), red_team=None),
    Mutant('07', FIRST, 'own closing counts as confirmed',
           'packages/storage/src/query/decision-follow-up.ts',
           'OR e.actor_session_id <> ${d}.session_id THEN',
           'OR 1 THEN',
           existing="missed", red_team=(1, ['rt-decision-state-entry.test.ts: has one state in the list, its Session, and at both entries, and the counts add up'])),
    Mutant('08', FIRST, 'superseded by a Session reads as not needed',
           'packages/storage/src/query/decision-follow-up.ts',
           'WHEN ${REVIEWED} AND NOT (${LEFT_LIST})',
           'WHEN NOT (${LEFT_LIST})',
           existing=(5, ['decision-follow-up-model.test.ts: agrees after every step, part 0', 'decision-follow-up-model.test.ts: agrees after every step, part 1']), red_team=None),
    Mutant('09', FIRST, 'step past the list is dropped, not unsaid',
           'packages/storage/src/decision-left.ts',
           'left.steps.map((step) => itemAt.get(step) ?? null)',
           'left.steps.flatMap((step) => itemAt.get(step) ?? [])',
           existing=(7, ['decision-follow-up-model.test.ts: agrees after every step, part 0', 'decision-follow-up-model.test.ts: agrees after every step, part 1']), red_team=None),
    Mutant('10', FIRST, 'empty places alone mean done',
           'packages/storage/src/decision-left.ts',
           'if (!places || (places.length === 0 && !rule))',
           'if (!places)',
           existing=(1, ['decision-follow-up.test.ts: is not known where a save says no place, which only a rule may']), red_team=None),
    Mutant('11', FIRST, 'rule lost where something is left',
           'packages/storage/src/decision-left.ts',
           '...(left.rule ? { rule: left.rule } : {}),\n    };',
           '...(left.rule && left.steps.length === 0 ? { rule: left.rule } : {}),\n    };',
           existing=(9, ['decision-follow-up.test.ts: is still open where it is a rule too', 'decision-follow-up-model.test.ts: agrees after every step, part 0']), red_team=None),
    Mutant('12', FIRST, 'decision off the list is not doubted',
           'packages/storage/src/decision-left.ts',
           'AND NOT (retired_at IS NULL AND position',
           'AND retired_at IS NULL AND NOT (position',
           existing="missed", red_team="missed"),
    Mutant('13', FIRST, 'spoken place doubts a retired one at the same place',
           'packages/storage/src/decision-left.ts',
           'AND NOT (retired_at IS NULL AND position IN',
           'AND NOT (position IN',
           existing="missed", red_team="missed"),
    Mutant('14', FIRST, 'App/patch adds no doubt',
           'packages/storage/src/session-record-service.ts',
           'outstandingSummary.created > 0',
           'false',
           existing=(6, ['decision-follow-up-model.test.ts: agrees after every step, part 0', "decision-follow-up.test.ts: answers with the places of the user's decisions that have a part nobody spoke for, until it is said"]), red_team=None),
    Mutant('15', FIRST, 'finalize adds no doubt',
           'packages/storage/src/store.ts',
           'itemsAdded > 0, normalizedDecisionInputs',
           'false, normalizedDecisionInputs',
           existing="missed", red_team=(1, ['single.test.ts: is that of the save that completes a start record with another list'])),
    Mutant('16', FIRST, 'old file never doubts',
           'packages/storage/src/project-data-same-words.ts',
           'const silent = side === "file" &&',
           'const silent = false && side === "file" &&',
           existing=(1, ['decision-left-import.test.ts: keeps what is said here, and doubts it only where it brings a step nobody has here']), red_team=None),
    Mutant('17', FIRST, 'old file wipes what was said',
           'packages/storage/src/project-data-same-words.ts',
           'return same && this.leftOf(same);',
           'return undefined;',
           existing=(1, ['decision-left-import.test.ts: keeps what is said here, and doubts it only where it brings a step nobody has here']), red_team=None),
    Mutant('18', FIRST, 'item IDs not mapped in a file',
           'packages/storage/src/project-data-same-words.ts',
           'items: left.items.map((id) => (id === null ? id : (this.itemFor.get(id) ?? id)))',
           'items: left.items',
           existing=(1, ['decision-left-import.test.ts: asks nothing of two copies that name one item by two IDs']), red_team=None),
    Mutant('19', FIRST, 'copies that only differ in left read alike',
           'packages/storage/src/project-data-same-words.ts',
           'return here.origin === file.origin && this.leftOf(here) === this.leftOf(file);',
           'return here.origin === file.origin;',
           existing="missed", red_team="missed"),
    Mutant('20', FIRST, 'only-left change of a stored decision is not written',
           'packages/storage/src/project-data-transfer.ts',
           '        stored.left_json !== current?.left_json ||\n',
           '',
           existing="missed", red_team="missed"),
    Mutant('21', FIRST, 'self-reported counts every done',
           'packages/storage/src/session-decision-list.ts',
           'if (followUp?.selfReported)',
           'if (followUp?.state === "done")',
           existing=(6, ['decision-follow-up.test.ts: counts each state, those done on their own word apart, and those of no recorded origin beside the total', 'decision-follow-up.test.ts: narrows to open, whatever their review, and counts the others still']), red_team=None),
    Mutant('22', FIRST, 'total ignores the state asked for',
           'packages/storage/src/session-decision-list.ts',
           ' && (filter.followUp ?? followUp?.state) === followUp?.state',
           '',
           existing=(12, ['decision-follow-up-model.test.ts: agrees after every step, part 0', 'decision-follow-up-model.test.ts: agrees after every step, part 1']), red_team=None),
    Mutant('23', FIRST, 'left not part of what a request says',
           'packages/storage/src/decision-left.ts',
           'return left ? [origin, left] : origin;',
           'return origin;',
           existing=(6, ['decision-left-import.test.ts: comes with the newer Session, whole, and goes back the same way', 'decision-left-import.test.ts: is told where only that differs, with the words of the items']), red_team=None),
    Mutant('24', FIRST, 'pairs in a file map one way only',
           'packages/storage/src/project-data-same-words.ts',
           'left.items.some((id) => id !== null && this.itemFor.has(id))',
           'left.items.every((id) => id !== null && this.itemFor.has(id))',
           existing=None, red_team=None),
    Mutant('31', SECOND, 'doubt only for a new row',
           'packages/storage/src/outstanding-item-service.ts',
           'gained: gainsOpenWork(',
           'gained: create.length > 0 && gainsOpenWork(',
           existing=(4, ['decision-follow-up.test.ts: follows the item where the list is written in another order, and where its words are written again', 'decision-follow-up.test.ts: doubts it where a write puts a step back that it had let go, until it  ...']), red_team=(7, ['histories.test.ts: read as they were told'])),
    Mutant('32', SECOND, 'words counted once',
           'packages/storage/src/decision-left.ts',
           'return left <= 0;',
           'return !had.size || !before.includes(text);',
           existing=(1, ['decision-follow-up.test.ts: doubts it where a write adds a step in the words of one it has, until  ...']), red_team=(1, ['single.test.ts: doubts it only for more open work: a write that lists one step twice'])),
    Mutant('33', SECOND, 'closed rows count as open work',
           'packages/storage/src/outstanding-item-service.ts',
           'words.filter((_, position) => !closedPlaces.has(position))',
           'words',
           existing=(4, ['decision-follow-up.test.ts: keeps what was said where a step a person has closed is put back', 'decision-follow-up-model.test.ts: agrees after every step, part 0']), red_team=(2, ['histories.test.ts: read as they were told'])),
    Mutant('34', SECOND, 'row that turned stays closed',
           'packages/storage/src/outstanding-item-service.ts',
           '!moved.has(row.id));\n    const closedPlaces',
           'true);\n    const closedPlaces',
           existing=(1, ['decision-follow-up.test.ts: doubts it where a write puts a step back that it had let go, until it  ...']), red_team=(5, ['histories.test.ts: read as they were told'])),
    Mutant('35', SECOND, 'stored words instead of sent',
           'packages/storage/src/outstanding-item-service.ts',
           'words.filter((_, position)',
           'stored.filter((_, position)',
           existing=(1, ['decision-follow-up.test.ts: keeps what was said where a write only hides a block of a step']), red_team="missed"),
    Mutant('36', SECOND, 'file closed rows count as open',
           'packages/storage/src/project-data-same-words.ts',
           'list.filter((_, position) => !closedPlaces.has(position))',
           'list',
           existing=(1, ['decision-left-import.test.ts: keeps what is said here where it only has a step open that was closed here']), red_team="missed"),
    Mutant('37', SECOND, 'closed rows here count as had',
           'packages/storage/src/project-data-same-words.ts',
           'here!.filter(({ status }) => status === "pending").map',
           'here!.map',
           existing="missed", red_team="missed"),
    Mutant('38', SECOND, 'file rows only',
           'packages/storage/src/project-data-same-words.ts',
           'const list = this.textsOf("outstanding_items", this.fileSessions.get(sessionId)!);',
           'const list = file!.map(({ text }) => String(text));',
           existing=(2, ['decision-left-import.test.ts: reads the list of its Session where it brings a step without an item', 'decision-left-import.test.ts: reads the list of its Session where it brings a step and every other w ...']), red_team=(1, ['import.test.ts: doubts it where the list of the file has a step with no item row'])),
    Mutant('39', SECOND, 'here read only for owners in the file items',
           'packages/storage/src/project-data-same-words.ts',
           'const ofItems = new Set([...this.fileSessions.keys(), ...this.file.outstanding_items.keys()]);',
           'const ofItems = new Set(this.file.outstanding_items.keys());',
           existing=(1, ['decision-left-import.test.ts: reads the list of its Session where it brings only the steps that are  ...']), red_team="missed"),
    Mutant('40', SECOND, 'old file never doubts',
           'packages/storage/src/project-data-same-words.ts',
           'const doubted = left && silent &&',
           'const doubted = false && left && silent &&',
           existing=(5, ['decision-left-import.test.ts: keeps what is said here, and doubts it only where it brings a step nobody has here', 'decision-left-import.test.ts: doubts it too where its Session words a step as another one']), red_team=(5, ['import.test.ts: doubts a decision said to be done where a step that left the list is on it again', 'import.test.ts: doubts it where a step of the list is written anew under the ID of another'])),
    Mutant('51', THIRD, 'event dated by the write, not by the row',
           'packages/storage/src/outstanding-item-service.ts',
           'item.from, to, source, actorSessionId, updatedAt);',
           'item.from, to, source, actorSessionId, at);',
           existing=(1, ['outstanding-items.test.ts: names the closer that wrote last where the work it recorded was done before']), red_team=(3, ['single.test.ts: is the last one where a Session closed it before', 'single.test.ts: is the last one where a person closed it before'])),
    Mutant('52', THIRD, 'event of a cleanup dated by the write',
           'packages/storage/src/outstanding-cleanup-service.ts',
           '          moved.updatedAt,\n',
           '          at,\n',
           existing="missed", red_team=(1, ['single.test.ts: is of the change that stands, and of its time, whoever wrote it and with a clock that was set back'])),
    Mutant('53', THIRD, 'leaving a list in the App reads as a verdict by hand',
           'packages/storage/src/query/decision-follow-up.ts',
           '`(${REVIEWED} AND e.actor_session_id IS NULL)`',
           'REVIEWED',
           existing=(1, ['decision-follow-up.test.ts: does not know of an item that only left the list, whoever edited it']), red_team=(3, ['histories.test.ts: read as they were told', 'import.test.ts: does not read as one nobody needs, done by hand before it left, once written again'])),
    Mutant('54', THIRD, 'place nobody spoke for adds nothing to the one that stays',
           'packages/storage/src/decision-left.ts',
           'left?.items ?? [null]',
           'left?.items ?? []',
           existing=(1, ['decision-follow-up.test.ts: keeps what each place of a decision left where a write lists it fewer times: a part nobody spoke for']), red_team="missed"),
    Mutant('55', THIRD, 'rule of a place that goes is lost',
           'packages/storage/src/decision-left.ts',
           'both.some((left) => left?.rule)',
           'both[0]?.rule',
           existing=(1, ['decision-follow-up.test.ts: keeps what each place of a decision left where a write lists it fewer times: that it is a rule']), red_team="missed"),
    Mutant('56', THIRD, 'listed fewer times: only the row that stays counts',
           'packages/storage/src/session-decision-service.ts',
           'leftOf(previous) ?? null',
           'previous.left_json',
           existing=(4, ['decision-follow-up.test.ts: keeps what each place of a decision left where a write lists it fewer times: a part that is open', 'decision-follow-up.test.ts: keeps what each place of a decision left where a write lists it fewer times: a part nobody spoke for']), red_team=(5, ['single.test.ts: keeps its open part where one stays, by patch', 'single.test.ts: keeps its open part where one stays, by replace'])),
    Mutant('57', THIRD, 'the same in an old file',
           'packages/storage/src/project-data-same-words.ts',
           'isListed(row) ? leftOnceGone(this.unlistedBy(sessionId))(read!) : read!.left_json',
           'read!.left_json',
           existing=(1, ['decision-left-import.test.ts: keeps what every place of a decision left where it lists it once where it stands twice here']), red_team="missed"),
    Mutant('58', THIRD, 'decision off the list is not doubted (12 again)',
           'packages/storage/src/decision-left.ts',
           'AND position NOT IN (SELECT value FROM json_each(?))',
           'AND retired_at IS NULL AND position NOT IN (SELECT value FROM json_each(?))',
           existing=(1, ['decision-follow-up.test.ts: doubts one that was off the list while a step came, where it is back with what it said']), red_team="missed"),
    Mutant('59', THIRD, 'App/patch adds no doubt (14 again)',
           'packages/storage/src/session-record-service.ts',
           'sessionId, gained, decisionInputs',
           'sessionId, false, decisionInputs',
           existing=(12, ["decision-follow-up.test.ts: answers with the places of the user's decisions that have a part nobody spoke for, until it is said", 'decision-follow-up.test.ts: keeps what was said where it adds no step, and doubts it where it adds one it does not speak of']), red_team=(10, ['histories.test.ts: read as they were told'])),
    Mutant('60', THIRD, 'finalize adds no doubt (15 again)',
           'packages/storage/src/store.ts',
           'sessionId, gained, normalizedDecisionInputs',
           'sessionId, false, normalizedDecisionInputs',
           existing="missed", red_team=(1, ['single.test.ts: is that of the save that completes a start record with another list'])),
    Mutant('61', THIRD, 'old file never doubts (16 and 40 again)',
           'packages/storage/src/project-data-same-words.ts',
           'left && this.bringsOpenWork(sessionId)',
           'false',
           existing=(6, ['decision-left-import.test.ts: keeps what is said here, and doubts it only where it brings a step nobody has here', 'decision-left-import.test.ts: doubts it too where its Session words a step as another one']), red_team=(5, ['import.test.ts: doubts a decision said to be done where a step that left the list is on it again', 'import.test.ts: doubts it where a step of the list is written anew under the ID of another'])),
]

STORAGE, MCP = "packages/storage/vitest.config.ts", "apps/mcp/vitest.config.ts"
HERE = "tests/storage/rt-decision-state/"
WIDER = ("row-versions", "import-json-shapes", "import-overwritten-columns", "project-data-row-round-trip",
         "import-release-export", "project-data-coverage", "request-fingerprint-column")
SUITES = {
    "existing": [(STORAGE, ["tests/storage/decision-follow-up", "tests/storage/decision-left-import",
                            "tests/storage/outstanding-items.test"]),
                 (MCP, ["tests/mcp/decision-follow-up-entry", "tests/mcp/decision-list.test"])],
    "red-team": [(STORAGE, [HERE + name for name in ("histories", "import", "single")]),
                 (MCP, ["tests/mcp/rt-decision-state-entry"])],
    "wider": [(STORAGE, ["tests/storage/" + name for name in WIDER])],
}
# How many histories the recorded runs of the red team tests played.
HISTORIES = {FIRST: ("60", "24", "10"), SECOND: ("100", "30", "0"), THIRD: ("100", "30", "0")}


def failures(tree, suite, planted_in):
    """Whether a run failed, and the tests that did."""
    one, two, three = HISTORIES[planted_in]
    env = dict(os.environ, RT_ONE=one, RT_TWO=two, RT_THREE=three)
    failed, names = False, []
    for config, files in SUITES[suite]:
        command = ["node", "node_modules/vitest/vitest.mjs", "run", "--maxWorkers=1", "--reporter=verbose"]
        run = subprocess.run(command + ["--config", config, *files], cwd=tree, env=env, capture_output=True, text=True)
        failed |= run.returncode != 0
        found = re.findall(r"^\s*× (.*?) \d+ms", run.stdout + run.stderr, re.M)
        names += [name.split(" > ")[0].split("/")[-1] + ": " + name.split(" > ")[-1] for name in found]
        if run.returncode != 0 and not found:
            print((run.stdout + run.stderr)[-800:])
    return failed, names


def main():
    if len(sys.argv) not in (3, 4) or sys.argv[1] not in ("check", *SUITES):
        sys.exit(__doc__)
    mode, tree = sys.argv[1:3]
    wanted = sys.argv[3].split(",") if len(sys.argv) == 4 else [mutant.id for mutant in MUTANTS]
    if mode != "check" and subprocess.run(["git", "diff", "--quiet", "HEAD"], cwd=tree).returncode != 0:
        sys.exit("The worktree has changes of its own.")
    for mutant in MUTANTS:
        if mutant.id not in wanted:
            continue
        path = os.path.join(tree, mutant.file)
        with open(path, encoding="utf-8") as file:
            source = file.read()
        places = source.count(mutant.old)
        if mode == "check" or places != 1:
            print(mutant.id, f"stands {places} times", mutant.what, flush=True)
            continue
        try:
            with open(path, "w", encoding="utf-8") as file:
                file.write(source.replace(mutant.old, mutant.new))
            failed, names = failures(tree, mode, mutant.planted_in)
        finally:
            with open(path, "w", encoding="utf-8") as file:
                file.write(source)
        print("caught" if failed else "MISSED", mutant.id, mutant.what, names, flush=True)


if __name__ == "__main__":
    main()
