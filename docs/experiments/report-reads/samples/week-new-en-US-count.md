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

## Elevation profile · The last record passed; 1 failed or unfinished record(s) have no recorded follow-up

The profile is now drawn from samples. The version that drew every point failed verification.

Last touched: `map/profile.ts`, `map/sample.ts`

## Search index · Stuck on a failed verification

Search runs on the new index, but rebuilding got slow; half was reverted and the rebuild now runs in batches.

- Rebuild the search index in batches: Rebuilding at once stops search.

Still to do: Find why the second batch stalls

Last touched: `search-batches`, `app/search/rebuild.ts`, `app/search/index.ts`, `app/search/queue.ts` of 4 files

## Tide table export · Not finished, with gaps

The tide table can be saved as CSV, with the units in the first row.

Not checked: Not opened in a spreadsheet on Windows

Still to do: Open the exported file once in a spreadsheet on Windows

Last touched: `src/export/csv.ts`

## Tide table times · Done

The tide table is no longer an hour off, and places across the date line are right too. It added hours to local time, which breaks when the day changes.

- Convert every time to UTC before computing: Local time repeats or skips an hour when the day changes.

## Offline drafts · Done

Drafts are saved locally first, so nothing is lost without a network. When both sides changed, the person compares them side by side, because a merge would silently drop one side.

- Let the person choose on a draft conflict; no automatic merge: A merge would drop one side without showing it.

Earlier records of this work still have 1 open item(s).

## Import of old notes · Done

Old notes can be imported and keep their tags.

## Map tile cache · Done

Tiles already seen are kept locally; when the cache is full, the least recently seen go first.

## Decisions across works

- Keep the cache and the drafts in a local folder: Both projects must work offline; no extra service.

## Uncertain

- Why the elevation profile failed: The records do not say why drawing every point failed, only that sampling passed.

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
