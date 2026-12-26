# Where 40,000 Sessions are still slow, and why the file grew

Measurements and one prototype on top of `cc89b549`, with synthetic data only. Nothing here changes the product: the
prototype is `arrival-check.patch`, applied to a separate checkout.

Tiers: S = 10,000 Sessions, 110 pages; M = 40,000 Sessions, 420 pages. Medians in ms, on one Linux machine; compare
numbers only within one table.

## One cause behind the overview, the save and the start

`KnowledgePageService.arrivedSessions` runs once per Knowledge page and passes every Session of the page's project whose
receipt is newer than the page's reviewed revision. Its cost is

    sum over projects of (pages x Sessions received after each page's reviewed revision)

A page whose first save came without a review token has reviewed revision 0, so it passes all of them. All pages of the
fixture are like that. Largest project: S 21 x 1,001 = 21,021 rows, M 81 x 4,001 = 324,081 rows, 15.4 times as many;
the save grew about 16 times. Each row also costs more at M, because the Sessions of one project no longer fit the 16 MiB
page cache (`row-cost.mjs`: 1.23 us a row with 16 MiB, 0.24 us with 256 MiB).

The overview (two requests), the context at a start and the reminder after a save all make this read. The API answers one
request at a time, so the others wait: activity takes 26 ms alone and 1,135 ms next to the Knowledge pages.

## The prototype

With r the reviewed revision of a page, p the time of its position and e the receipt revision of a Session, a page can
have a late arrival only if `min{completed_at : e > r} <= p`. One pass over each project's Sessions gives that minimum for
every r, so the cost is `sum over projects of (Sessions + pages)`. Only pages that pass the check make their own read. No
schema change and no cache.

M, 7 runs, before -> after:

| Pages of the file | Overview, both batches | Knowledge pages alone | Attention alone | Context, task | Context, task and file | Save, shared files | Save, own files |
| --- | --- | --- | --- | --- | --- | --- | --- |
| fixture: 420, never reviewed | 1,670 -> 632 | 1,046 -> 105 | 408 -> 267 | 625 -> 108 | 745 -> 172 | 695 -> 94 | 621 -> 108 |
| reviewed: 420, positions spread | 932 -> 461 | 394 -> 108 | 270 -> 193 | 206 -> 94 | 264 -> 151 | 195 -> 68 | 197 -> 66 |
| few: at most 6 a project, 0-50 % waiting | 461 -> 421 | 81 -> 46 | 181 -> 151 | 90 -> 77 | 157 -> 182 | 63 -> 52 | 62 -> 69 |

The two increases in the last row are within the spread of the runs. Both builds gave the same Knowledge pages,
Attention list and context on six files, three of them with 51 to 57 of 110 pages that do have late arrivals.

In Chromium (5 runs, largest paint of the overview): fixture 1,888 -> 920, few 856 -> 836. The gain a user can see needs
many pages with a long unreviewed backlog.

An earlier form returned every Session to JavaScript and took the minimum there. It was as fast, but `rows` rose by about
2,500 per call in the read baseline; the present form adds 1 or 2 rows and saves 2 statements and about 67,000 VM steps.

## The size at M

611.1 MB, or 566.9 MB when rebuilt with VACUUM. Each line is the rebuilt file with that one change:

| Change | Rebuilt, MB | Saved, MB |
| --- | --- | --- |
| no `related_work_paths` (its postings read from `session_paths`) | 482.7 | 84.2 |
| paths of `session_paths` as integer ids | 493.3 | 73.6 |
| `idx_search_paths_basename` for Knowledge rows only | 528.3 | 38.6 |
| no `idx_path_stats_rank` | 554.4 | 12.5 |
| no `idx_session_paths_narrow` | 556.3 | 10.6 |

## Starting (S, 12 runs)

1.7.36 294 ms, this base 382 ms, this base with the compile cache of Node.js 285 ms. Of the 88 ms more, 77 are module
loading (328 files, 3.26 MB -> 440 files, 4.91 MB), 8 opening the file and building the services, 0 the projection look.

## Running it

Node.js 26.15.1, this checkout built, and a built checkout of 1.7.36 (`0c4533f3`) for the old file.

```sh
node fixture.mjs --old=<1.7.36> --tier=M --out=<work>/M   # the synthetic file, written by 1.7.36
node upgrade.mjs --work=<work> --tier=M                    # new.sqlite
node pages.mjs --work=<work> --tier=M                      # reviewed.sqlite, few.sqlite
node overview.mjs --work=<work> --tier=M [--root=<patched build>] [--database=<file>] [--probe]
node agent.mjs --work=<work> --tier=M [--root=<patched build>] [--database=<file>] [--probe]
node same-answers.mjs --work=<work> --tier=S --random=1 [--root=<patched build>]
node row-cost.mjs --work=<work> --tier=M
node sizes.mjs --work=<work> --tier=M --variant=original
node tables.mjs --work=<work> --tier=M
node startup.mjs --work=<work> --tier=S --old=<1.7.36>
node screen.mjs --work=<work> --tier=M [--root=<patched build>]
```

`results/results.json` holds the numbers of the tables above.
