#!/usr/bin/env python3
"""take.py <brief name> "<heading of the report>" [--again]   (01-01) Take in one report: save it, then only the checks its brief calls for.
The four backend questions were run on reports of work without product code, and their red lines were passed over each time."""
import os, re, subprocess, sys
S = os.path.dirname(os.path.abspath(__file__)); os.chdir(S); name, head, *more = sys.argv[1:]
b = next((p for p in (f"redesign/prompt-{name}.md", f"redesign/prompt-impl-{name}.md") if os.path.exists(p)), None)
if not b: sys.exit(f"擋：找不到 {name} 的任務書")
rep = f"redesign/cloud/rep-{name}.md"; brief = open(b, encoding="utf8").read(); bad = 0
def run(*a):
    global bad
    r = subprocess.run(a, capture_output=True, text=True); out = (r.stdout + r.stderr).strip()
    if out: print(out[-1500:])
    bad |= r.returncode != 0
    return r.returncode
if run("python3", "tx-extract.py", head, rep, *more): sys.exit(1)
if re.search(r"產品改動：有", "\n".join(brief.split("\n")[:8])) and "## 後端四問" in brief: run("bash", "check-backend.sh", "report", rep)
else: run("bash", "check-backend.sh", "flake", rep); run("bash", "check-no-product.sh", b)
if "comprehension" in name: run("python3", "comprehension-check.py", "report", rep)
t = open(rep, encoding="utf8").read()
if not re.search(r"\b[0-9a-f]{40}\b", t): print("擋：回報沒有完整提交編號"); bad = 1
print("可以收件" if not bad else "先處理上面的項目"); sys.exit(bool(bad))
