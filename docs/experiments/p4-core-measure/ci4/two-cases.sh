#!/bin/sh
# usage: two-cases.sh <builds dir> <log dir> <round> <sha...>: the two gated import cases of the read-path bench,
# one process each. <builds dir>/<sha> is a built checkout.
builds=$1; logs=$2; round=$3; shift 3
for sha in "$@"; do for c in preview reimport; do
  case $c in preview) name="previewProjectDataImport (all projects)";; *) name="importProjectData (all projects, already present)";; esac
  log="$logs/$c-$(echo "$sha" | cut -c1-8)-$round.log"
  (cd "$builds/$sha" && node packages/storage/bench/read-paths.bench.mjs 5000 "--case=$name" > "$log" 2>&1)
  echo "$round $c $sha exit $? $(grep '│ 0 ' "$log" | awk -F'│' '{print "median" $5 "p90" $6}')"
done; done
