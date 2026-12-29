#!/usr/bin/env bash
# Build every contender, prove they agree, then time them. Linux x64; needs bun (pinned), clang 16+, curl, unzip.
set -euo pipefail
cd "$(dirname "$0")/../../.."
W=$PWD; S=$W/data/scratch; mkdir -p "$S/bin" "$S/dl" "$S/oracle-cache"
fetch() { curl -fsSL --retry 3 -o "$S/dl/$2" "$1/$2"; echo "$3  $S/dl/$2" | sha256sum -c -; }
fetch https://github.com/oven-sh/bun/releases/download/bun-v1.5.0 bun-linux-x64.zip "$BUN15_SHA256"
fetch https://github.com/anomalyco/blood/releases/download/v0.0.26 blood-0.0.26-linux-x86_64.tar.gz "$BLOOD_SHA256"
unzip -qo "$S/dl/bun-linux-x64.zip" -d "$S/bun15"; mkdir -p "$S/blood"; tar xzf "$S/dl/blood-0.0.26-linux-x86_64.tar.gz" -C "$S/blood"
B15=$S/bun15/bun-linux-x64/bun; BLOOD=$S/blood/blood; export BLOOD_DB=$RUNNER_TEMP/blooddb
read -ra PKGS <<<"${PKGS:-doctrine consult yak gate}"

echo "::group::build"
bun scripts/build.ts
for m in jit aot aot-record; do "$B15" --no-env-file spikes/blood/bench/build-tuned.ts "$m" "$S/bin/ts15-$m"; done
echo 'console.log("hi")' >"$S/floor.ts"; "$B15" compile "$S/floor.ts" --outfile "$S/bin/floor"
"$B15" compile spikes/blood/bench/stages.ts --outfile "$S/bin/stages"
bun spikes/blood/scan/gen.ts >spikes/blood/scan/rules.blood
(cd spikes/blood; "$BLOOD" pkg lock; for p in "${PKGS[@]}"; do [ "$p" = ladder ] || "$BLOOD" build "$p.main" -o "$S/bin/$p"; done)
bun spikes/blood/bench/bench.ts --record "${PKGS[@]}"
"$B15" --no-env-file spikes/blood/bench/build-tuned.ts aot-pgo "$S/bin/ts15-aot-pgo" "$(ls "$S"/order/*.order | paste -sd, -)"
for p in "${PKGS[@]}"; do [ "$p" = ladder ] || "$B15" --no-env-file spikes/blood/bench/build-tuned.ts aot-lean "$S/bin/ts15-aot-lean-$p" "$p"; done
ls -la "$S/bin" dist
echo "::endgroup::"

{ echo "$(nproc) vCPU, $(lscpu | sed -n 's/^Model name: *//p'), load $(cut -d' ' -f1-3 /proc/loadavg)"; } | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
bun spikes/blood/bench/bench.ts --runs "${RUNS:-150}" "${PKGS[@]}"

# What an AOT eris spends before any verb runs, in ms (medians of 40).
bun -e 'const r=Array.from({length:40},()=>JSON.parse(Bun.spawnSync([process.argv[1]]).stdout.toString()));for(const k of Object.keys(r[0]))console.log("stage",k,r.map(x=>x[k]).sort((a,b)=>a-b)[20].toFixed(2))' "$S/bin/stages" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
