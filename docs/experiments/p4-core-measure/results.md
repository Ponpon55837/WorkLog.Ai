# 量測結果（由 `report.mjs results.jsonl` 產生）

### 時間 ms（上限 1.15）

| 情境 | n | 基準中位（範圍） | 新版中位（範圍） | 比例 | 基準對基準 | 判定 |
|---|---|---|---|---|---|---|
| import M full fresh object | 5 | 16480 (15595–21985) | 19233 (17324–21707) | 1.17 | 1.08 | 超標 |
| import M full fresh stream | 5 | 21075 (20190–21859) | 22238 (21275–22905) | 1.06 | 0.98 | 在上限內 |
| import M small replace object | 5 | 5269 (4877–5647) | 5488 (4432–6001) | 1.04 | 0.90 | 分不出來 |
| import M small half object | 5 | 4198 (3866–4362) | 4620 (4159–5886) | 1.10 | 1.13 | 分不出來 |
| import M full replace object | 5 | 20646 (19310–22575) | 23805 (20842–27333) | 1.15 | 0.97 | 超標 |
| import M full replace stream | 5 | 31820 (27312–32957) | 34063 (32440–38069) | 1.07 | 0.95 | 在上限內 |
| import M full half object | 5 | 20968 (16135–23829) | 19939 (18753–26138) | 0.95 | 0.86 | 分不出來 |
| import M full half stream | 5 | 27401 (23786–29304) | 29529 (23364–33194) | 1.08 | 0.96 | 在上限內 |
| import M full resend object | 5 | 11886 (11590–12768) | 13179 (11733–13665) | 1.11 | 1.01 | 在上限內 |
| import M full resend stream | 5 | 14979 (14851–16849) | 15433 (14439–18297) | 1.03 | 1.05 | 分不出來 |
| import M small fresh object | 5 | 1940 (1811–2050) | 2084 (1981–2342) | 1.07 | 0.95 | 在上限內 |
| import M small fresh stream | 5 | 2673 (2596–3238) | 3194 (2764–3222) | 1.19 | 1.06 | 超標 |
| import M small replace stream | 5 | 5382 (4850–5860) | 5564 (5296–6480) | 1.03 | 0.95 | 分不出來 |
| import M small half stream | 5 | 4808 (4545–5683) | 4996 (4789–5071) | 1.04 | 0.98 | 在上限內 |
| import M small resend object | 5 | 1238 (1191–1357) | 1315 (1269–1429) | 1.06 | 0.96 | 在上限內 |
| import M small resend stream | 5 | 1661 (1566–1783) | 1856 (1678–1918) | 1.12 | 1.03 | 在上限內 |
| writes M finalize | 5 | 14936 (14707–16215) | 15421 (14829–16942) | 1.03 | 1.01 | 在上限內 |
| writes M item | 5 | 1098 (989–1470) | 1247 (1078–1371) | 1.14 | 1.05 | 在上限內 |
| writes M knowledge | 5 | 6395 (5938–6677) | 6332 (5921–7052) | 0.99 | 0.97 | 分不出來 |
| upgrade S | 5 | 19476 (17802–20442) | 20516 (19145–21792) | 1.05 | 1.06 | 分不出來 |
| upgrade M | 5 | 77900 (74599–96131) | 83563 (78748–92228) | 1.07 | 1.06 | 在上限內 |
| upgrade L | 5 | 449957 (416559–477516) | 467947 (411979–518951) | 1.04 | 1.02 | 在上限內 |
| import L full replace stream | 5 | 37031 (35408–40761) | 39528 (36254–42115) | 1.07 | 0.98 | 在上限內 |
| import L full half stream | 5 | 31063 (30686–34067) | 33413 (32662–34469) | 1.08 | 0.98 | 在上限內 |

### 尖峰 MiB（上限 1.1）

| 情境 | n | 基準中位（範圍） | 新版中位（範圍） | 比例 | 基準對基準 | 判定 |
|---|---|---|---|---|---|---|
| import M full fresh object | 5 | 659 (657–663) | 661 (628–665) | 1.00 | 0.99 | 分不出來 |
| import M full fresh stream | 5 | 355 (350–367) | 337 (327–353) | 0.95 | 0.98 | 在上限內 |
| import M small replace object | 5 | 258 (256–260) | 254 (252–256) | 0.98 | 0.99 | 在上限內 |
| import M small half object | 5 | 255 (250–256) | 275 (274–279) | 1.08 | 1.01 | 在上限內 |
| import M full replace object | 5 | 880 (868–934) | 901 (870–905) | 1.02 | 1.05 | 分不出來 |
| import M full replace stream | 5 | 489 (479–500) | 527 (503–562) | 1.08 | 1.00 | 在上限內 |
| import M full half object | 5 | 895 (833–922) | 925 (903–928) | 1.03 | 0.99 | 在上限內 |
| import M full half stream | 5 | 494 (491–524) | 515 (508–534) | 1.04 | 1.05 | 分不出來 |
| import M full resend object | 5 | 700 (699–703) | 726 (723–737) | 1.04 | 1.00 | 在上限內 |
| import M full resend stream | 5 | 410 (405–411) | 427 (421–456) | 1.04 | 0.99 | 在上限內 |
| import M small fresh object | 5 | 193 (192–194) | 190 (188–190) | 0.98 | 1.00 | 在上限內 |
| import M small fresh stream | 5 | 152 (151–152) | 157 (157–158) | 1.04 | 0.99 | 在上限內 |
| import M small replace stream | 5 | 218 (214–219) | 212 (211–213) | 0.97 | 0.98 | 在上限內 |
| import M small half stream | 5 | 215 (212–222) | 240 (238–245) | 1.11 | 1.01 | 超標 |
| import M small resend object | 5 | 192 (189–195) | 185 (183–187) | 0.97 | 1.02 | 在上限內 |
| import M small resend stream | 5 | 155 (153–156) | 155 (153–155) | 1.00 | 0.99 | 分不出來 |
| writes M finalize | 5 | 169 (158–171) | 167 (162–171) | 0.99 | 0.99 | 在上限內 |
| writes M item | 5 | 120 (119–120) | 121 (120–122) | 1.01 | 1.00 | 在上限內 |
| writes M knowledge | 5 | 144 (143–146) | 144 (142–147) | 1.00 | 1.00 | 分不出來 |
| upgrade S | 5 | 156 (153–159) | 163 (161–164) | 1.05 | 1.01 | 在上限內 |
| upgrade M | 5 | 173 (171–173) | 185 (183–186) | 1.07 | 1.00 | 在上限內 |
| upgrade L | 5 | 244 (235–247) | 243 (237–251) | 1.00 | 0.99 | 分不出來 |
| import L full replace stream | 5 | 789 (764–813) | 788 (786–812) | 1.00 | 1.02 | 分不出來 |
| import L full half stream | 5 | 802 (770–811) | 787 (784–812) | 0.98 | 1.01 | 在上限內 |

### 不受機器影響的數字（插樁單次）

| 情境 | 語句 基→新 | VM 步 基→新 | 寫入列 基→新 | 匯入結果 新版 加/改/略/衝突 |
|---|---|---|---|---|
| import M full fresh object | 247786 → 247821 (1.00) | 80570341 → 87127680 (1.08) | 663083 → 695593 (1.05) | 199477/0/0/0 |
| import M full fresh stream | 247786 → 247821 (1.00) | 80570341 → 87127680 (1.08) | 663083 → 695593 (1.05) | 199477/0/0/0 |
| import M small replace object | 5437 → 5440 (1.00) | 37940216 → 38631730 (1.02) | 8322 → 10039 (1.21) | 0/1717/18153/0 |
| import M small half object | 2865 → 2867 (1.00) | 36594866 → 36989520 (1.01) | 4163 → 5022 (1.21) | 0/859/19011/0 |
| import M full replace object | 53297 → 53315 (1.00) | 69057763 → 75197188 (1.09) | 84060 → 101459 (1.21) | 0/17399/182078/0 |
| import M full replace stream | 53297 → 53315 (1.00) | 69057763 → 75197188 (1.09) | 84060 → 101459 (1.21) | 0/17399/182078/0 |
| import M full half object | 27199 → 27209 (1.00) | 55511916 → 58646917 (1.06) | 42024 → 50723 (1.21) | 0/8699/190778/0 |
| import M full half stream | 27199 → 27209 (1.00) | 55511916 → 58646917 (1.06) | 42024 → 50723 (1.21) | 0/8699/190778/0 |
| import M full resend object | 445 → 445 (1.00) | 7208814 → 7245795 (1.01) | 1 → 1 (1.00) | 0/0/199477/0 |
| import M full resend stream | 445 → 445 (1.00) | 7208814 → 7245795 (1.01) | 1 → 1 (1.00) | 0/0/199477/0 |
| import M small fresh object | 24843 → 24852 (1.00) | 8029031 → 8675737 (1.08) | 66096 → 69301 (1.05) | 19870/0/0/0 |
| import M small fresh stream | 24843 → 24852 (1.00) | 8029031 → 8675737 (1.08) | 66096 → 69301 (1.05) | 19870/0/0/0 |
| import M small replace stream | 5437 → 5440 (1.00) | 37940216 → 38631730 (1.02) | 8322 → 10039 (1.21) | 0/1717/18153/0 |
| import M small half stream | 2865 → 2867 (1.00) | 36594866 → 36989520 (1.01) | 4163 → 5022 (1.21) | 0/859/19011/0 |
| import M small resend object | 183 → 183 (1.00) | 720726 → 724331 (1.01) | 1 → 1 (1.00) | 0/0/19870/0 |
| import M small resend stream | 183 → 183 (1.00) | 720726 → 724331 (1.01) | 1 → 1 (1.00) | 0/0/19870/0 |
| writes M finalize | 62312 → 62312 (1.00) | 29944826 → 29992836 (1.00) | 31710 → 31710 (1.00) |  |
| writes M item | 10001 → 10001 (1.00) | 954376 → 1149376 (1.20) | 7000 → 8000 (1.14) |  |
| writes M knowledge | 32669 → 32669 (1.00) | 6338342 → 6460342 (1.02) | 11000 → 11000 (1.00) |  |
| upgrade S | 915638 → 926768 (1.01) | 53716255 → 54366687 (1.01) | 576409 → 587471 (1.02) |  |
| upgrade M | 3483496 → 3526547 (1.01) | 216593576 → 218983454 (1.01) | 2244507 → 2287427 (1.02) |  |
| upgrade L | 16451522 → 16666291 (1.01) | 1129270745 → 1141017957 (1.01) | 11078040 → 11292335 (1.02) |  |
| import L full replace stream | 43528 → 43543 (1.00) | 197444614 → 202857269 (1.03) | 68785 → 82989 (1.21) | 0/14204/185771/0 |
| import L full half stream | 22230 → 22238 (1.00) | 186308842 → 189265177 (1.02) | 34404 → 41508 (1.21) | 0/7104/192871/0 |

### 其他量（中位）

| 情境 | 版 | 讀檔 ms | 寫入 ms | 開啟 ms | 開啟尖峰 MiB | WAL MiB | DB MiB |
|---|---|---|---|---|---|---|---|
| import M full fresh object | base | 467 | 16009 |  |  | 130 |  |
| import M full fresh object | head | 546 | 18634 |  |  | 130 |  |
| import M full fresh stream | base | 6697 | 14447 |  |  | 130 |  |
| import M full fresh stream | head | 7289 | 14979 |  |  | 130 |  |
| import M small replace object | base | 58 | 5205 |  |  | 7 |  |
| import M small replace object | head | 61 | 5429 |  |  | 7 |  |
| import M small half object | base | 58 | 4136 |  |  | 4 |  |
| import M small half object | head | 58 | 4562 |  |  | 4 |  |
| import M full replace object | base | 458 | 20234 |  |  | 67 |  |
| import M full replace object | head | 507 | 23297 |  |  | 67 |  |
| import M full replace stream | base | 9236 | 22584 |  |  | 67 |  |
| import M full replace stream | head | 9201 | 25160 |  |  | 67 |  |
| import M full half object | base | 536 | 20431 |  |  | 37 |  |
| import M full half object | head | 529 | 19277 |  |  | 37 |  |
| import M full half stream | base | 8254 | 19173 |  |  | 37 |  |
| import M full half stream | head | 9628 | 19901 |  |  | 37 |  |
| import M full resend object | base | 595 | 11395 |  |  | 0 |  |
| import M full resend object | head | 508 | 12688 |  |  | 0 |  |
| import M full resend stream | base | 8050 | 7586 |  |  | 0 |  |
| import M full resend stream | head | 7905 | 8080 |  |  | 0 |  |
| import M small fresh object | base | 56 | 1887 |  |  | 13 |  |
| import M small fresh object | head | 56 | 2012 |  |  | 13 |  |
| import M small fresh stream | base | 951 | 1725 |  |  | 13 |  |
| import M small fresh stream | head | 1037 | 1980 |  |  | 13 |  |
| import M small replace stream | base | 1006 | 4376 |  |  | 7 |  |
| import M small replace stream | head | 1063 | 4501 |  |  | 7 |  |
| import M small half stream | base | 938 | 3853 |  |  | 4 |  |
| import M small half stream | head | 990 | 3979 |  |  | 4 |  |
| import M small resend object | base | 52 | 1186 |  |  | 0 |  |
| import M small resend object | head | 56 | 1239 |  |  | 0 |  |
| import M small resend stream | base | 904 | 774 |  |  | 0 |  |
| import M small resend stream | head | 942 | 892 |  |  | 0 |  |
| writes M finalize | base |  |  |  |  | 4 |  |
| writes M finalize | head |  |  |  |  | 4 |  |
| writes M item | base |  |  |  |  | 4 |  |
| writes M item | head |  |  |  |  | 4 |  |
| writes M knowledge | base |  |  |  |  | 4 |  |
| writes M knowledge | head |  |  |  |  | 4 |  |
| upgrade S | base |  |  | 2419 | 130 | 16 | 89 |
| upgrade S | head |  |  | 3348 | 148 | 16 | 89 |
| upgrade M | base |  |  | 7865 | 152 | 16 | 377 |
| upgrade M | head |  |  | 10349 | 185 | 16 | 377 |
| upgrade L | base |  |  | 51796 | 244 | 16 | 2324 |
| upgrade L | head |  |  | 72643 | 243 | 16 | 2324 |
| import L full replace stream | base | 8125 | 29083 |  |  | 57 |  |
| import L full replace stream | head | 8083 | 31390 |  |  | 57 |  |
| import L full half stream | base | 7062 | 24161 |  |  | 32 |  |
| import L full half stream | head | 7235 | 26230 |  |  | 32 |  |
