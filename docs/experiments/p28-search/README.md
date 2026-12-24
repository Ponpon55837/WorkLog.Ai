# The `search` projection, tried before it is built (#659 P2-8)

A prototype of the specified projection on the real projector and schema, in tables of its own (`p28_search_*`), a truth
computed from the fact tables without its code, and random histories through the product's own writers. Synthetic data
only; no product file is changed. Baseline `8d706656869b0518478f35faa0e769795968a72f`; the task is
`tools/gate-cloud/brief-p28-search.md` at `1f0570598b95895a1d9958ec970c7e0a88232b6f`.

## Run

`pnpm install --frozen-lockfile && pnpm build`, then here, with Node 24.24.0 and 26.15.1 (both SQLite 3.54.1):

```sh
node run-cases.mjs [part of a name]     # the counterexamples and the hand-written cases
node run-history.mjs --seed 10000 --histories 17 --steps 250 --W 3
node run-kill.mjs 1 25                  # SIGKILL while slices are applied
node run-static.mjs                     # words fingerprint, text columns, derived tables, drifted statistics, older build
node run-mutants.mjs                    # every wrong version, each under `timeout 120`, must be red
node run-cost.mjs [part ...]            # Node 26 only: "1,000", "20,000", "width", "rename"
```

The histories reported: seeds 10000 to 17000 by thousands, 17 histories of 250 steps each, W 3, 4, 12, 3, 4, 12, 3, 4,
even thousands on Node 26, odd ones on Node 24, in UTC, Asia/Kathmandu, America/St_Johns and Pacific/Apia.

## Files

| File | What it is |
|---|---|
| `projection.mjs` | the projection; `fault` makes a wrong version, `as: "written"` and `beyond: "empty"` are the spec's wording |
| `facts.mjs`, `truth.mjs` | rows in a fixed order; the truth: its own word cutting, path keys, sections and full-text state |
| `read-gate.mjs`, `readers.mjs` | the attempt before a read and the three answers; the product's `SearchRepository` on the new tables |
| `world.mjs` | stores, slices, comparisons and the history; `mendReset` mends finding H1 from outside |

## What was guessed

1. Stored JSON that does not parse counts as empty, without a skip, as today.
2. `SEARCH_FIELDS` does not exist; the order of the chunks is that of today's loader.
3. `enumerate` and `expand` go from Sessions to Knowledge in one call when the first has no owner left.
4. Behind, every ranked document is checked against the facts before the limit, not only the listed ones.
5. "First look at `octet_length`" names no limit, so none is applied: any limit changes today's answers.
6. Paths are made well-formed before repeats are merged (finding H2).
7. More than 2^W chunks: the first 2^W are kept and the document is marked `oversized` (finding M2).
8. A record whose stored text cannot be read is `derive_failed` without a project, so every project's answer is short of it.

## Results

- 34,000 steps, 7,358 full comparisons (tables, skips, statistics record, every token, bm25 of six queries): no
  difference. 11,879 complete answers equal today's; 1,412 more were not compared, because a cut document moves bm25.
- 204 of the equal answers name another of several equally strong paths (finding L1); both sides then read in path order.
- 50 kills, all settled to the truth. 22 wrong versions red on Node 26; on Node 24 the missing `resetLastInsertRowid` stays
  green, because that version does not check the rowid.
- 20,000 Sessions and 5,000 Knowledge records, 180,000 chunks: build 19.3 s (today 8.8 s), full-text table 24.2 MB (17.3 MB),
  recall of a word 99 ms (91 ms), one title changed 1.68 ms (1.32 ms); after 5,000 more documents the first search 0.19 s
  and `behind` (1.6 s), then 4.1 s of slices.
- Full-text size of 6,250 documents after `optimize`: W 4 4.86 MB, W 10 5.47, W 12 5.94, W 13 6.06, W 16 6.46. Build times do
  not differ beyond the noise.
- A project renamed with 8,000 Sessions and 8,000 Knowledge records: 38 s, and 5.6 s with Knowledge read by the index of
  `walk_seq` (finding M1).

## Limits

- `mendReset` is on everywhere but in the H1 cases: without it no history gets past its first rebuild on Node 26.
- Histories use W 3 and 4 to reach the limit of chunks; W 12 is what the cases and costs use.
- "raw move" (a Session moved to another project by SQL) is not a product write; nothing in the product does it.
- The older build is this build on a file whose tables were exchanged by hand, not a released 1.7.36.
- One machine, synthetic text; times are of one run (medians where the script says so).
- Not run: `pnpm test:retrieval-quality`, the full suite, and the App on a file of its own.
