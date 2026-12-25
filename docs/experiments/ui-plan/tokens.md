# 設計變數對照

來源：`packages/ui-tokens/tokens.css`（基準）對 `workbench.html` 的 `ink` 配色。括號是 `var()` 使用次數（apps/web、apps/desktop、ui-tokens）。

對比度由 `tools/contrast.mjs` 直接讀 tokens.css 算（WCAG 2，半透明底先疊好再算），不是肉眼看：

- 舊深色（`contrast-before.md`）：58 組有 3 組不過（強調、危險、完成色疊在 `bg-muted` 加淡底上：4.26、4.07、3.97）。
- 墨藍（`contrast-after.md`）：58 組 0 組不過。文字最低 4.65（危險色），圖形最低 4.10。

## 改值（C1）

| 變數                  | 舊         | 新                               | 預覽的名字                                   |
| --------------------- | ---------- | -------------------------------- | -------------------------------------------- |
| `bg-canvas`（19）     | `#0d1117`  | `oklch(0.185 0.024 258)`         | `bg-base`                                    |
| `bg-surface`（38）    | `#151b23`  | `oklch(0.23 0.024 258)`          | `bg-surface`                                 |
| `bg-muted`（20）      | `#21262d`  | `oklch(0.285 0.024 258)`         | `bg-raised`                                  |
| `border`（74）        | `#30363d`  | `oklch(0.43 0.024 258)`          | `thread`，只當裝飾線                         |
| `border-muted`（96）  | `#242b34`  | `oklch(0.34 0.024 258)`          | 沒有；清單分隔線用，介於 `border` 與底色之間 |
| `border-strong`（10） | `#8b949e`  | `oklch(0.63 0.024 258)`          | `line`，控制項邊界，至少 3:1                 |
| `fg`（97）            | `#e6edf3`  | `oklch(0.94 0.008 258)`          | `fg`                                         |
| `fg-muted`（262）     | `#9198a1`  | `oklch(0.77 0.019 258)`          | `fg-muted`                                   |
| `fg-on-accent`（3）   | `#0d1117`  | `oklch(0.2 0.04 250)`            | `on-accent`                                  |
| `accent`（87）        | `#4493f8`  | `oklch(0.79 0.115 238)`          | `accent`                                     |
| `accent-soft`（18）   | 10%        | 強調色 16%                       | `accent-soft`                                |
| `success`（28）       | `#3fb950`  | `oklch(0.8 0.13 150)`            | 預覽用固定綠色                               |
| `attention`（26）     | `#d29922`  | `oklch(0.83 0.14 82)`            | `warn`                                       |
| `danger`（32）        | `#f85149`  | `oklch(0.72 0.17 25)`            | `bad` 是 0.70，見下                          |
| `done`（11）          | `#a371f7`  | `oklch(0.78 0.11 305)`           | 沒有；「已結案」狀態要用                     |
| `*-soft`（其他狀態）  | 10%        | 各色 10%                         | 沒有                                         |
| `*-border`            | 40%        | 各色 48%                         | `link-line`                                  |
| `diagram-tone-1`～`3` | 各自的色碼 | 等於 `accent`、`done`、`success` | 沒有；架構圖分組                             |

**危險色不照抄**：預覽的 0.70 疊在 `bg-muted` 加淡底上只有 3.98，低於 4.5。改成 0.72、淡底維持 10%，得 4.65。

## 刪（C2、C3）

| 變數                                               | 併到           | 為什麼多餘                           |
| -------------------------------------------------- | -------------- | ------------------------------------ |
| 整個 `:root[data-theme="light"]`                   | －             | 規則 2，只有深色                     |
| `bg-inset`（13）、`bg-subtle`（14）                | `bg-canvas`    | 預覽只有三階底色，凹下去就是最底那階 |
| `bg-hover`（17）                                   | `bg-muted`     | 同一階                               |
| `fg-subtle`（15）                                  | `fg-muted`     | 第三級文字只差一點點，卻要另外顧對比 |
| `accent-emphasis`（15）                            | `accent`       | 實心按鈕改成亮底深字，不需要第二個藍 |
| `danger-emphasis`（4）                             | `danger`       | 同上                                 |
| `fg-on-emphasis`（5）                              | `fg-on-accent` | 同上                                 |
| `border-on-emphasis`（0）、`success-emphasis`（0） | －             | 沒有人用                             |

C1 先讓舊名字指向新名字，畫面當下就一致；C3 才改使用處並刪掉名字，共 83 處。

## 新增

**沒有非新增不可的變數。** 預覽多出來的，逐一對過：

| 預覽                   | 結論                                                         |
| ---------------------- | ------------------------------------------------------------ |
| `hover`、`press`       | 用 `bg-muted`；按下已有 `transform` 回饋                     |
| `fg-disabled`          | 現有元件停用時用 `opacity: 0.5`，不另設                      |
| `link-line`            | 等於 `accent-border`（改 48%）                               |
| `t13`～`t32`           | 現有 `text-sm`～`text-3xl` 數值相同；`text-xs` 12px 見裁定 5 |
| `lh-*`、`w-*`          | 只有閱讀正文用 1.8，寫在那個元件裡                           |
| `s2`～`s64`            | 現有 `space-*`；2px 只有一處，直接寫                         |
| `r-row`、`r-card`      | 沿用 `radius` 6px、`radius-outer` 10px；差 2px 不值得多一組  |
| `d-*`、`ease`          | 沿用 `duration-*`、`ease-standard`                           |
| `control`、`action`    | 沿用 `control-height`                                        |
| `nav-size`             | 沿用 `sidebar-rail-width`，值 56 改 72（C6）                 |
| `list-size`、`measure` | 只有工作台一處用，寫在那個元件裡                             |

沒人用就跟著刪：`header-height`（6）、`sidebar-width`（1）在 C6 拿掉頂端列與寬側欄之後。
