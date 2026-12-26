# Bounded reads of the time statistics (prototype)

Reference for the implementer of #659, phase 3, card 1. Synthetic data only.

With `T` = one day and a range that ends at `E`, the Sessions that started before `E` and completed from it on are

    { r : E <= completed < E + T, started < E }  +  { r : completed >= E + T, started < E }

and every Session of the second set is at least `T` long, since `completed - started > T`. The first set is a bounded
range of `idx_sessions_project_voided_completed`; the second is read from the partial index of the long Sessions,
`idx_sessions_long_completed`. The sets are disjoint and both are in key order, so SQLite merges them without a sort.
The completion index also holds the verification state as its last column, so the counts per day read no Session row.

Run with Node 26 (VM steps). `<base>` is the storage `dist` built from the base commit, placed inside
`packages/storage/` so that its imports resolve; `<new>` is this branch's `packages/storage/dist`.

| Script | What it does |
| --- | --- |
| `make.mjs <S\|M\|L> <out> <base> [full]` | the product generator's file, with starts added; the upgraded copy; time and size |
| `measure.mjs <fixture.json> <base> <new>` | executions, rows, VM steps, cold pages and ms, before and after; answers must be equal |
| `correct.mjs <new> [groups] [seed]` | random files against a row-by-row truth, then 12 wrong versions that must be red |
| `attack.mjs <fixture.json> <new>` | cost of writes, one very long Session, unreadable rows, the proposed page bound |
| `scope.mjs <fixture.json> <new>` | long Sessions of another project add no VM step |
| `states.mjs <base> <new>` | the "not in progress" conditions and the start rule, before and after |
| `plan.mjs <fixture.json> <base> <new>` | the plans of the timeline's own statements |
