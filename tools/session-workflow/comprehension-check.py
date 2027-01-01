#!/usr/bin/env python3
"""comprehension-check.py brief|report <file>   (01-01, the user: 「所以應用在我們的工作流嗎」)
A test of what Agents understand also asks what they understood before, question by question, and asks at least one thing
in other words. An average hid one skill that got worse (arXiv 2601.19897, table 5); questions in the words of the text
hid what was only memorised (table 1).
brief:   「舊題重考：<題號或題組> ≥1」（or 無（reason of 6 letters or more），「間接題：<題號>」，「逐題」, and no average as the pass mark.
report:  a table 「| 題 | 舊或新 | 直接或間接 | 對 | 次數 |」; each row 對 = 次數 or the report says 沒過: <題>; old and indirect rows are there."""
import re, sys
kind, path = sys.argv[1:3]; s = open(path, encoding="utf8").read(); bad = []
if kind == "brief":
    old = re.search(r"^舊題重考：(.+)$", s, re.M); ind = re.search(r"^間接題：(.*\d.*)$", s, re.M)
    if not old or not (re.search(r"\d", old[1]) or re.match(r"無（.{6,}）", old[1])): bad.append("要有「舊題重考：<題號>」，或「舊題重考：無（理由）」")
    if not ind: bad.append("要有「間接題：<題號>」，至少一題不用回應原句、要推一步")
    if "逐題" not in s: bad.append("要寫逐題列結果")
    if re.search(r"平均.{0,8}(過|達|≥|>=|以上)", s): bad.append("不可以用平均當過關標準")
else:
    rows = [[c.strip() for c in l.strip().strip("|").split("|")] for l in s.splitlines() if re.match(r"\s*\|.*\|\s*(舊|新)\s*\|\s*(直接|間接)\s*\|", l)]
    if not rows: bad.append("要有逐題的表：| 題 | 舊或新 | 直接或間接 | 對 | 次數 |")
    else:
        if not any(r[1] == "舊" for r in rows) and not re.search(r"^舊題重考：無（.{6,}）", s, re.M): bad.append("表裡沒有舊題")
        if not any(r[2] == "間接" for r in rows): bad.append("表裡沒有間接題")
        for r in rows:
            if len(r) < 5 or not (r[3].isdigit() and r[4].isdigit()): bad.append(f"{r[0]}：對與次數要是數字")
            elif (r[3] != r[4] or int(r[4]) < 5) and not re.search(rf"沒過：.*{re.escape(r[0])}", s): bad.append(f"{r[0]}：{r[3]}／{r[4]}，要列進「沒過：」")
for b in bad: print("擋（理解測試）：" + b)
sys.exit(bool(bad))
