#!/usr/bin/env bash
# Runs the given cases (default: all) on this checkout and on WI_MAIN_ROOT, a built checkout of `main`, at the same time.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
out="${WI_CENSUS_OUT:-$(mktemp -d)}"
mkdir -p "$out"
cases=("$@")
if [ ${#cases[@]} -eq 0 ]; then
  for file in "$here"/[0-9]*.mjs; do cases+=("$(basename "$file" .mjs)"); done
fi
for issue in "${cases[@]}"; do
  echo "$issue base $root"
  [ -n "${WI_MAIN_ROOT:-}" ] && echo "$issue main $WI_MAIN_ROOT"
done | xargs -P "${WI_CENSUS_JOBS:-4}" -L 1 bash -c \
  'WI_PRODUCT_ROOT="$3" WI_PRODUCT_LABEL="$2" timeout 110 node --disable-warning=ExperimentalWarning "$0/$1.mjs" >"'"$out"'/$1.$2.json" 2>"'"$out"'/$1.$2.err" || echo "$1 $2: exit $?"' "$here"
node "$here/report.mjs" "$out"
