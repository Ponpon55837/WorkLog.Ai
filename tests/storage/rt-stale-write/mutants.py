"""The mistakes the red team of #747 planted in 6d9c6f67a, and which tests noticed each.

  python3 mutants.py check COPY [IDS]      whether each pattern stands once in the code of that copy
  python3 mutants.py existing COPY [IDS]   plants each in turn and runs the tests the change came with
  python3 mutants.py red-team COPY [IDS]   the same with the tests of the red team

COPY is a copy of the repository of its own, with its packages in place: product files are changed in it, one at a time,
and put back. Only one run may use a copy. IDS is a list as 01,04.

What came of them in 6d9c6f67a:
  15       missed by `existing`; `red-team` notices it.
  09       missed by `existing`; tests/storage/outstanding-items.test.ts and tests/server/server.test.ts notice it.
  22       missed by `existing`; the undo tests of tests/e2e/work-intelligence.spec.ts notice it.
  01       changes nothing: an update rests on every field it sends, the status with them. Only the test that compares
           the table with docs/rest-api.md notices it.
  02       noticed by that one test alone among `existing`, though it changes what is stored; `red-team` notices it.
  the rest noticed by `existing`. `red-team` was given 01-04, 06-09, 11 and 15 and missed 01, 03, 06 and 09; 03 is
           noticed with RT_SEGMENTS=2000.
"""
import re
import subprocess
import sys
from pathlib import Path

STORAGE = "packages/storage/vitest.config.ts"
WEB = "apps/web/vitest.config.ts"
EXISTING = {
    STORAGE: ["tests/storage/knowledge-stale-write.test.ts", "tests/storage/stale-write-others.test.ts"],
    "apps/server/vitest.config.ts": ["tests/server/knowledge-stale-write.test.ts"],
    WEB: ["tests/web/api/write-basis.test.ts", "tests/web/composables", "tests/web/stores"],
}
RED_TEAM = {STORAGE: ["tests/storage/rt-stale-write"], WEB: ["tests/web/composables/rt-stale-write.test.ts"]}

CORE = "packages/core/src/index.ts"
WRITE = "packages/storage/src/knowledge-person-write.ts"
SERVICE = "packages/storage/src/knowledge-service.ts"
VERSION = "packages/storage/src/outstanding-item-version.ts"
ITEMS = "packages/storage/src/outstanding-item-service.ts"
DECISIONS = "packages/storage/src/session-decision-service.ts"
OPERATIONS = "apps/web/src/utils/operation-ids.ts"
CONFLICT = "apps/web/src/composables/useKnowledgeEditorConflict.ts"

# id, what, file, old, new
MUTANTS = [
    ("01", "an archive no longer rests on the status", CORE, 'status: ["title", "body", "status"]', 'status: ["title", "body"]'),
    ("02", "a confirmation no longer rests on the paths", CORE, 'confirm: ["title", "body", "appliesTo"]', 'confirm: ["title", "body"]'),
    ("03", "a mark no longer rests on the mark withdrawn", CORE, '"conventionConfirmedAt", "conventionWithdrawal"]', '"conventionConfirmedAt"]'),
    ("04", "an edit rests on the first field it sends only", WRITE, "KNOWLEDGE_CONTENT_FIELDS.filter((field) => input[field] !== undefined),", "KNOWLEDGE_CONTENT_FIELDS.filter((field) => input[field] !== undefined).slice(0, 1),"),
    ("05", "an id stored for another record counts", WRITE, "row.knowledge_id === knowledgeId && asked(stored)", "asked(stored)"),
    ("06", "a confirmation and an edit of the same words are one operation", SERVICE, 'sameContent(masked(after), masked(next)) && changedFields.includes("lastConfirmedAt") === (input.confirm === true)', "sameContent(masked(after), masked(next))"),
    ("07", "a version leaves the time out", VERSION, "JSON.stringify([text, updatedAt])", "JSON.stringify([text])"),
    ("08", "a version leaves the text out", VERSION, "JSON.stringify([text, updatedAt])", "JSON.stringify([updatedAt])"),
    ("09", "the status shown is not compared", VERSION, "(expectedStatus !== undefined && status !== expectedStatus) || ", ""),
    ("10", "the write of one item compares nothing", ITEMS, "this.statusConflict(this.rowsOfItems([itemId]), seen)", "this.statusConflict(this.rowsOfItems([itemId]), {})"),
    ("11", "the review shown is not compared", DECISIONS, "expectedStatus !== undefined && expectedStatus !== row.review_status", "false"),
    ("12", "a decision whose Knowledge is in force is judged again", DECISIONS, 'row.review_status !== "promoted" || !inForce', 'row.review_status !== "promoted" || inForce'),
    ("13", "a repository URL shown as none is not compared", "packages/storage/src/project-repository.ts", "expectedRepositoryUrl === undefined ||", "expectedRepositoryUrl == null ||"),
    ("14", "a rule of a fork that was not shown counts as read", SERVICE, "Boolean(rule && row && sameContent(", "Boolean(!rule || row && sameContent("),
    ("15", "the cleanup panel's version is of words it does not show", "packages/storage/src/outstanding-cleanup-service.ts", "itemVersion({ text: snapshot.text,", "itemVersion({ text: snapshot.current_text,"),
    ("16", "an id is kept after its answer", OPERATIONS, "    unanswered.delete(said);\n", ""),
    ("17", "a write sent again has a new id", OPERATIONS, "unanswered.get(said) ?? crypto.randomUUID()", "crypto.randomUUID()"),
    ("18", "a batch does not say what status it showed", "apps/web/src/stores/outstanding-items.ts", "              expectedStatus,\n              versions", "              versions"),
    ("19", "using the latest version of a field does not count as deciding", CONFLICT, "[field]: latestForm.value[field] };\n    decide(field);", "[field]: latestForm.value[field] };"),
    ("20", "a draft put back is saved over the version it did not read", CONFLICT, "    editor.knowledgeEditorNewer = editor.knowledgeEditor;\n    editor.knowledgeEditor = before.item;\n", "    editor.knowledgeEditorNewer = editor.knowledgeEditor;\n"),
    ("21", "a promotion told of a review keeps resting on the old one", "apps/web/src/composables/useKnowledge.ts", "{ ...draft, knowledgeId, decision: reviewed.decision }", "{ ...draft, knowledgeId }"),
    ("22", "an undo rests on the status it goes back to", "apps/web/src/components/domain/OutstandingItemsBox.vue", "    status: previous,\n    expectedStatus: applied,", "    status: previous,\n    expectedStatus: previous,"),
]


def run(copy: Path, name: str, tests: dict) -> list:
    """The tests of the side the mistake is on: a stub stands for the server in those of the web."""
    noticed = []
    for config, files in tests.items():
        if (config == WEB) != name.startswith("apps/web"):
            continue
        done = subprocess.run(["npx", "vitest", "run", "--config", config, *files], cwd=copy, capture_output=True, text=True)
        said = re.sub(r"\x1b\[[0-9;]*m", "", done.stdout + done.stderr)
        failed = sorted(set(re.findall(r"^\s*FAIL\s+(.+)$", said, re.M)))
        if done.returncode and not failed:
            failed = [f"no test named, exit {done.returncode}: {said[-300:]}"]
        noticed += failed
    return noticed


def main() -> None:
    how, copy = sys.argv[1], Path(sys.argv[2])
    ids = set(sys.argv[3].split(",")) if len(sys.argv) > 3 else None
    for number, what, name, old, new in MUTANTS:
        if ids and number not in ids:
            continue
        path = copy / name
        code = path.read_text()
        if code.count(old) != 1:
            print(number, "PATTERN STANDS", code.count(old), "TIMES", flush=True)
            continue
        if how == "check":
            continue
        path.write_text(code.replace(old, new))
        try:
            noticed = run(copy, name, RED_TEAM if how == "red-team" else EXISTING)
        finally:
            path.write_text(code)
        print(f"{number} {what}: {f'noticed by {len(noticed)}, first {noticed[0][:150]}' if noticed else 'MISSED'}", flush=True)


main()
