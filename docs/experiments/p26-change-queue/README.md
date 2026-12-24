# P2-6 change queue: is the change map complete?

Acceptance evidence for migration 76 (`record_changes` and the `trg_queue_*` triggers), #659. It runs against the
triggers the migration makes; none of it is a standing test. Run `pnpm build` first, then each script with Node.

| Script            | Question                                                                          | Output            |
| ----------------- | --------------------------------------------------------------------------------- | ----------------- |
| `run-owners.mjs`  | Recomputing only the owners the queue names, is the reference index the rebuilt one? | `out-owners.txt`  |
| `run-corpus.mjs`  | Around every write: is each search document and each changed projection part covered? | `out-corpus.txt`  |
| `run-columns.mjs` | One column at a time: does any changed result lack a queue row?                   | `out-columns.txt` |
| `run-upgrade.mjs` | How long does the migration hold the write lock; what do two openers see?         | `out-upgrade.txt` |

`WITHOUT=<table,…>` removes those tables' queue triggers, and each of the first three must then fail.

## Results

1. Owners: the 36 written cases and 24 random sequences of `p20-record-refs` pass. Without the entry of
   `outstanding_item_events`, 4 cases and 21 sequences fail; without that of `outstanding_cleanup_proposal_evidence`,
   3 and 15.
2. Every write of the corpus: each document the search queue marks has a queue row for the same Session or Knowledge,
   and no changed part of the four projections lacks a covering row.
3. Column by column (45 tables, 460 columns, every table that is not derived): no changed result lacks a row.
4. Truth of files and links: `p26-file-history/truth.mjs` and `p20-adjacency/truth.mjs`. The link truth's `table` reader
   orders and filters its ends by `status`, `voided_at`, `completed_at`, `started_at` and `project_id`, which are the
   columns of the two input groups; it also loads `projects.name` and `sessions.title`, which no answer of it reads.
   `walk_seq` orders too and is written once, at the insert, which queues the row.

## Columns a projection reads for which no mutation changed a result

| Column                                   | Why                                                                              |
| ---------------------------------------- | -------------------------------------------------------------------------------- |
| `projects.id`                            | A key: never updated, and a new Project has no record to project yet.            |
| `sessions.walk_seq`                      | Assigned by the database; a statement cannot supply it.                          |
| `session_links.walk_seq`                 | As above.                                                                        |
| `session_links.id`                       | The link's identity. A copy of a link with another id is refused (unique ends).  |
| `raw_snapshots.captured_at`              | Orders a Session's handoffs; the values tried kept the order of the two seeded.  |
| `knowledge_feedback.id`                  | The row's identity; no other value tried passed the table's checks.              |
| `outstanding_cleanup_proposal_evidence.id` | The row's identity; a copy is refused (one evidence row per proposal and Session). |

## Limits

- Primary keys are never updated by the product (`tests/storage/record-changes.test.ts`), so the experiment only
  inserts with other keys.
- SQLite lets a `TEXT PRIMARY KEY` hold `NULL`. The product writes none; the queue triggers skip such a row, so keys are
  not offered `NULL` here.
- The rebuilt projections are the reference truths and the search loaders as they are today. A projection written later
  that reads another column needs its own run.
