#!/usr/bin/env python3
"""limits-raised.py <repo> <base> <head> [--all]: every limit a test or a gate allows that is wider after than before (12-31, after an outside review
found two that the count of tests could not show).
A limit is a number a comparison holds something to. wider(l) <=> an upper bound grew, a lower bound fell, or a tolerance grew. The lines of a hunk are paired by
their text without its numbers; a bound whose words changed is paired in order. Named constants count where their name says limit. Each needs a line in limits-read.tsv."""
import difflib, hashlib, re, subprocess, sys, os
S = os.path.dirname(os.path.abspath(__file__)); repo, base, head = sys.argv[1:4]
git = lambda *a: subprocess.run(['git', '-C', repo, *a], capture_output=True, text=True).stdout
UP = re.compile(r'toBeLessThan(?:OrEqual)?\(|<=?\s*[\d_(]|\b(?:MAX|LIMIT|CEILING|TOLERANCE|BUDGET|max|limit|ceiling|tolerance|budget|allowed|slack|headroom)\w*["\']?\s*[:=]', re.I); LOW = re.compile(r'toBeGreaterThan(?:OrEqual)?\(|>=?\s*[\d_(]|\b(?:MIN|min|floor|threshold)\w*["\']?\s*[:=]', re.I)
NUM = re.compile(r'(?<![\w.#"])\d[\d_]*(?:\.\d+)?(?![\w])'); val = lambda l: [float(x.replace('_', '')) for x in NUM.findall(l)]; key = lambda l: NUM.sub('#', l.strip())
read = {l.split('\t')[0]: l.rstrip('\n').split('\t')[1:] for l in open(S + '/limits-read.tsv')} if os.path.exists(S + '/limits-read.tsv') else {}
bad = 0
for f in git('diff', '--name-only', '--diff-filter=M', '--no-renames', base, head, '--', 'tests', 'scripts', '*bench*', '*vitest*', '*.json', ':!pnpm-lock.yaml', ':!apps/web/src').split('\n'):
    if not f or f.startswith('docs/') or 'work-baseline' in f: continue
    a, b, buf = [], [], []
    def flush():
        global bad
        olds = [l for l in a if UP.search(l) or LOW.search(l)]; news = [l for l in b if UP.search(l) or LOW.search(l)]
        used = set()
        for o in olds:
            c = [n for n in news if id(n) not in used and key(n) == key(o)] or [n for n in news if id(n) not in used and difflib.SequenceMatcher(None, key(o), key(n)).ratio() > .7]
            if not c: continue
            n = c[0]; used.add(id(n)); x, y = val(o), val(n)
            if len(x) != len(y) or x == y: continue
            up = bool(UP.search(o)); wide = any((q > p) if up else (q < p) for p, q in zip(x, y))
            if not wide: continue
            h = hashlib.sha256((f + key(n) + str(y)).encode()).hexdigest()[:10]
            if h in read and '--all' not in sys.argv: continue
            bad += 1; print(f'{h}\t{f}\n    - {o.strip()[:170]}\n    + {n.strip()[:170]}')
    for l in git('diff', '-U0', '--no-renames', base, head, '--', f).split('\n'):
        if l.startswith('@@'): flush(); a, b = [], []
        elif l.startswith('-') and not l.startswith('---'): a.append(l[1:])
        elif l.startswith('+') and not l.startswith('+++'): b.append(l[1:])
    flush()
print(f'放寬而沒讀過的上限：{bad}'); sys.exit(bad > 0)
