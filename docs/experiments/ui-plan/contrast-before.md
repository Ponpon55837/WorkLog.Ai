| 前景             | 底（由下往上疊）                   |  對比 | 門檻 | 結果     |
| ---------------- | ---------------------------------- | ----: | ---: | -------- |
| `fg`             | `bg-canvas`                        | 16.02 |  4.5 | 過       |
| `fg`             | `bg-surface`                       | 14.65 |  4.5 | 過       |
| `fg`             | `bg-muted`                         | 12.88 |  4.5 | 過       |
| `fg-muted`       | `bg-canvas`                        |  6.50 |  4.5 | 過       |
| `fg-muted`       | `bg-surface`                       |  5.94 |  4.5 | 過       |
| `fg-muted`       | `bg-muted`                         |  5.23 |  4.5 | 過       |
| `accent`         | `bg-canvas`                        |  6.11 |  4.5 | 過       |
| `accent`         | `bg-surface`                       |  5.59 |  4.5 | 過       |
| `accent`         | `bg-muted`                         |  4.91 |  4.5 | 過       |
| `success`        | `bg-canvas`                        |  7.45 |  4.5 | 過       |
| `success`        | `bg-surface`                       |  6.82 |  4.5 | 過       |
| `success`        | `bg-muted`                         |  5.99 |  4.5 | 過       |
| `attention`      | `bg-canvas`                        |  7.50 |  4.5 | 過       |
| `attention`      | `bg-surface`                       |  6.86 |  4.5 | 過       |
| `attention`      | `bg-muted`                         |  6.03 |  4.5 | 過       |
| `danger`         | `bg-canvas`                        |  5.65 |  4.5 | 過       |
| `danger`         | `bg-surface`                       |  5.16 |  4.5 | 過       |
| `danger`         | `bg-muted`                         |  4.54 |  4.5 | 過       |
| `done`           | `bg-canvas`                        |  5.64 |  4.5 | 過       |
| `done`           | `bg-surface`                       |  5.16 |  4.5 | 過       |
| `done`           | `bg-muted`                         |  4.54 |  4.5 | 過       |
| `accent`         | `bg-canvas` + `accent-soft`        |  5.42 |  4.5 | 過       |
| `accent`         | `bg-surface` + `accent-soft`       |  4.87 |  4.5 | 過       |
| `accent`         | `bg-muted` + `accent-soft`         |  4.26 |  4.5 | **不過** |
| `success`        | `bg-canvas` + `success-soft`       |  6.51 |  4.5 | 過       |
| `success`        | `bg-surface` + `success-soft`      |  5.84 |  4.5 | 過       |
| `success`        | `bg-muted` + `success-soft`        |  5.10 |  4.5 | 過       |
| `attention`      | `bg-canvas` + `attention-soft`     |  6.56 |  4.5 | 過       |
| `attention`      | `bg-surface` + `attention-soft`    |  5.89 |  4.5 | 過       |
| `attention`      | `bg-muted` + `attention-soft`      |  5.13 |  4.5 | 過       |
| `danger`         | `bg-canvas` + `danger-soft`        |  5.14 |  4.5 | 過       |
| `danger`         | `bg-surface` + `danger-soft`       |  4.66 |  4.5 | 過       |
| `danger`         | `bg-muted` + `danger-soft`         |  4.07 |  4.5 | **不過** |
| `done`           | `bg-canvas` + `done-soft`          |  5.05 |  4.5 | 過       |
| `done`           | `bg-surface` + `done-soft`         |  4.55 |  4.5 | 過       |
| `done`           | `bg-muted` + `done-soft`           |  3.97 |  4.5 | **不過** |
| `fg`             | `bg-canvas` + `accent-soft`        | 14.21 |  4.5 | 過       |
| `fg`             | `bg-surface` + `accent-soft`       | 12.78 |  4.5 | 過       |
| `fg`             | `bg-muted` + `accent-soft`         | 11.17 |  4.5 | 過       |
| `fg-muted`       | `bg-canvas` + `accent-soft`        |  5.76 |  4.5 | 過       |
| `fg-muted`       | `bg-surface` + `accent-soft`       |  5.18 |  4.5 | 過       |
| `fg-muted`       | `bg-muted` + `accent-soft`         |  4.53 |  4.5 | 過       |
| `fg-on-accent`   | `accent`                           |  6.11 |  4.5 | 過       |
| `fg-on-accent`   | `danger`                           |  5.65 |  4.5 | 過       |
| `fg`             | `bg-surface` + `neutral-soft`      |  8.95 |  4.5 | 過       |
| `fg`             | `bg-surface` + `attention-counter` |  7.95 |  4.5 | 過       |
| `diagram-tone-1` | `bg-canvas`                        |  6.11 |  4.5 | 過       |
| `diagram-tone-2` | `bg-canvas`                        |  6.33 |  4.5 | 過       |
| `diagram-tone-3` | `bg-canvas`                        |  7.45 |  4.5 | 過       |
| `diagram-tone-4` | `bg-canvas`                        |  7.48 |  4.5 | 過       |
| `diagram-tone-5` | `bg-canvas`                        |  7.53 |  4.5 | 過       |
| `diagram-tone-6` | `bg-canvas`                        |  9.07 |  4.5 | 過       |
| `border-strong`  | `bg-canvas`                        |  6.15 |    3 | 過       |
| `border-strong`  | `bg-surface`                       |  5.63 |    3 | 過       |
| `border-strong`  | `bg-muted`                         |  4.95 |    3 | 過       |
| `border`         | `bg-canvas`                        |  1.55 | 裝飾 | 不適用   |
| `border`         | `bg-surface`                       |  1.42 | 裝飾 | 不適用   |
| `border`         | `bg-muted`                         |  1.25 | 裝飾 | 不適用   |

58 組，3 組不過。
