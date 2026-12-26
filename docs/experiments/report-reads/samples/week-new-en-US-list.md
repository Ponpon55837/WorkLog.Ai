# September 7 to September 13

2026-09-07 — 2026-09-13 · Days of UTC

The tide table shows the right times and can be exported as CSV. When this was written, the search index rebuild and the draft conflict compare had not passed verification.

| What was done | Where it stands |
| --- | --- |
| Offline routes | Then: passed with gaps → since “Resume for offline routes”: In progress |
| Elevation profile | The last record passed; 1 failed or unfinished record(s) have no recorded follow-up |
| Search index | Stuck on a failed verification |
| Tide table export | Not finished, with gaps |
| Tide table times | Done |
| Offline drafts | Then: failed verification → since “Offline drafts: conflict compare fixed”: Done |
| Import of old notes | Done |

1 more below.

**Decisions**

- Convert every time to UTC before computing
- Let the person choose on a draft conflict; no automatic merge
- Rebuild the search index in batches
- 1 more below.

**Happened after this report**

- Resume for offline routes (in progress)
- Offline drafts: conflict compare fixed (passed)

---

## Offline routes · In progress

A route can be downloaded ahead and read without a signal.

Earlier records of this work still have 1 open item(s).

Last touched: `map/offline.ts`

Source Sessions: 2e1fde14-c37a-49d1-87f6-3afd1a97538d

## Elevation profile · The last record passed; 1 failed or unfinished record(s) have no recorded follow-up

The profile is now drawn from samples. The version that drew every point failed verification.

Last touched: `map/profile.ts`, `map/sample.ts`

Source Sessions: 90c32ebf-6bcf-48a9-a1a3-b9022d29f8d2, 36d2bd06-998c-4801-8953-53dd7b21bcba

## Search index · Stuck on a failed verification

Search runs on the new index, but rebuilding got slow; half was reverted and the rebuild now runs in batches.

- Rebuild the search index in batches: Rebuilding at once stops search.

Still to do: Find why the second batch stalls

Last touched: `search-batches`, `app/search/rebuild.ts`, `app/search/index.ts`, `app/search/queue.ts` of 4 files

Source Sessions: 9885f258-1557-47fe-bdd8-66d38e95aaea, 72d1a109-6f81-4778-9358-b111492ab6f1, 20eefbba-1d5e-45e4-88de-8f00fe47beb9

## Tide table export · Not finished, with gaps

The tide table can be saved as CSV, with the units in the first row.

Not checked: Not opened in a spreadsheet on Windows

Still to do: Open the exported file once in a spreadsheet on Windows

Last touched: `src/export/csv.ts`

Source Sessions: 1d424835-01e1-49ef-9ee4-d6c0ea82a1dd, 8e3140be-6b0b-47f6-9ec2-47c06756d306

## Tide table times · Done

The tide table is no longer an hour off, and places across the date line are right too. It added hours to local time, which breaks when the day changes.

- Convert every time to UTC before computing: Local time repeats or skips an hour when the day changes.

Source Sessions: 92374553-6b54-4d00-9191-5fba28f77e73, 84077e61-7b4b-4ff9-b54c-0b91fe5749cb, 7e2b12b2-ac86-450b-9bae-cc672228fc3c

## Offline drafts · Done

Drafts are saved locally first, so nothing is lost without a network. When both sides changed, the person compares them side by side, because a merge would silently drop one side.

- Let the person choose on a draft conflict; no automatic merge: A merge would drop one side without showing it.

Earlier records of this work still have 1 open item(s).

Source Sessions: a0850e46-c786-4c68-94da-bfb50c52010d, 2a9cbbe8-4500-4d91-b2ee-93574611d679

## Import of old notes · Done

Old notes can be imported and keep their tags.

Source Sessions: 61d5da0a-3523-4e4e-9fd3-8be1f1466fd7, 32de6499-08e5-4759-93e2-a6aa217a0203

## Map tile cache · Done

Tiles already seen are kept locally; when the cache is full, the least recently seen go first.

Source Sessions: 9bf47966-df5d-4dec-9eda-564df083e927, 1956d778-93b5-4b17-a58d-4f6b1489bb55

## Decisions across works

- Keep the cache and the drafts in a local folder: Both projects must work offline; no extra service.

Source Sessions: a0850e46-c786-4c68-94da-bfb50c52010d, 9bf47966-df5d-4dec-9eda-564df083e927

## Uncertain

- Why the elevation profile failed: The records do not say why drawing every point failed, only that sampling passed.

Source Sessions: 90c32ebf-6bcf-48a9-a1a3-b9022d29f8d2, 36d2bd06-998c-4801-8953-53dd7b21bcba

## Other work

- Size of attachment previews (Paper Boat Notes, was not verified, 1 open item(s))
- Update the map licence text (Trail Map, passed)
- Prepare test data for GPX import (Trail Map, was not verified)
- Tidy the command help (Tide CLI, was not verified)
- Fix typos on the settings page (Paper Boat Notes, passed)
- Adjust dark theme contrast (Paper Boat Notes, passed with gaps)
- Enlarge the zoom buttons (Trail Map, passed)
- Update dependencies (Tide CLI, passed)
- Add a moon phase column to the tide table (Tide CLI, passed)
- 1 voided record(s) not listed.

## Left open, with no later record of it

Judged from work records only; anything not recorded is not here.

- Try the preview with a very tall image (Size of attachment previews)

---

Based on 27 work records · Report version: 08e9d31f-2a8e-48d9-be05-cf598abef215 · Presentation revision: 0 · state read 2026-09-16 03:00

Source changes: voided 1

## Original report sources (including hidden sections)

- 4debfd2f-2e3b-4d3b-b328-3da45865f4af
- f070aefc-bbec-4635-85db-2f3da496a7f6
- 3b065eab-c031-45cb-82be-92f4dfb8909e
- 0db399d4-cb22-40db-86fd-1a9a53b15323
- 36d2bd06-998c-4801-8953-53dd7b21bcba
- 20eefbba-1d5e-45e4-88de-8f00fe47beb9
- 2e1fde14-c37a-49d1-87f6-3afd1a97538d
- 8d894220-18fa-469c-85a5-8bd53f616682
- e3725f5a-09e7-43e7-a105-b5d7bf94009c
- 99e512a9-f670-4947-8acb-760c20be8480
- 49250c1f-7433-439b-9441-16f45505b59e
- 72d1a109-6f81-4778-9358-b111492ab6f1
- d392bc4d-b1d5-44f4-898d-74173f1cd5d0
- 32de6499-08e5-4759-93e2-a6aa217a0203
- 8e3140be-6b0b-47f6-9ec2-47c06756d306
- 2a9cbbe8-4500-4d91-b2ee-93574611d679
- 90c32ebf-6bcf-48a9-a1a3-b9022d29f8d2
- 1d424835-01e1-49ef-9ee4-d6c0ea82a1dd
- 4191e02d-e46e-4c50-b333-c5151d49b374
- 1956d778-93b5-4b17-a58d-4f6b1489bb55
- 61d5da0a-3523-4e4e-9fd3-8be1f1466fd7
- 7e2b12b2-ac86-450b-9bae-cc672228fc3c
- 9885f258-1557-47fe-bdd8-66d38e95aaea
- 84077e61-7b4b-4ff9-b54c-0b91fe5749cb
- 9bf47966-df5d-4dec-9eda-564df083e927
- a0850e46-c786-4c68-94da-bfb50c52010d
- 92374553-6b54-4d00-9191-5fba28f77e73
