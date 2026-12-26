#!/usr/bin/env python3
"""Hook check before create_session / send_message (12-26): what is sent is the brief that was checked, not a retyped copy.
The rule gate.sh has for local agents: over 600 characters is work, whatever its heading. It must equal a redesign/ or gates/ prompt-*.md, byte for byte but for
outer blanks, and that file must pass check-brief.sh and outbound-check.py. Any other text only has to pass outbound-check.py."""
import glob, json, os, re, subprocess, sys, tempfile
S = os.path.dirname(os.path.abspath(__file__))
def crash(kind, e, tb): print(f"gate: 檢查自己出錯，先不送：{kind.__name__}: {e}", file=sys.stderr); os._exit(2)
sys.excepthook = crash  # a check that crashed has not passed
i = json.load(sys.stdin).get("tool_input", {})
text = (i.get("prompt") or i.get("message") or "").strip()
if not text: sys.exit(0)
def run(*a): return subprocess.run(a, cwd=S, capture_output=True, text=True)
def stop(m): print("gate: " + m, file=sys.stderr); sys.exit(2)
with tempfile.NamedTemporaryFile("w", suffix=".md", encoding="utf8") as t:
    t.write(text + "\n"); t.flush()
    r = run("python3", "outbound-check.py", "text", t.name)
    if r.returncode: stop("外送檢查沒過：" + (r.stdout + r.stderr).strip()[:600])
if len(text) <= 600 and not re.search(r"^# 任務", text, re.M): sys.exit(0)
for f in glob.glob(S + "/redesign/**/prompt-*.md", recursive=True) + glob.glob(S + "/gates/**/prompt-*.md", recursive=True):
    if open(f, "rb").read().strip() == text.encode():
        r = run("bash", "check-brief.sh", os.path.relpath(f, S))
        if r.returncode: stop(f"{os.path.relpath(f, S)} 沒過 check-brief：" + (r.stdout + r.stderr).strip()[:900])
        sys.exit(0)
stop("這份任務書和任何 prompt-*.md 都不一樣。先改檔案、過檢查，再把檔案原文整份送出")
