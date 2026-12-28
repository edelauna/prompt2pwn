#!/bin/sh
# Forensic: extract the full app tree from the rollback-20260922 image layers
# already unpacked under /tmp/prompt2pwn-forensics/rollback-20260922.d and
# hash every file. Read-only.
set -eu
DIR=/tmp/prompt2pwn-forensics/rollback-20260922.d
mkdir -p "$DIR/app"
for LAYER in $(deno eval 'const m=JSON.parse(Deno.readTextFileSync(Deno.args[0]));console.log(m[0].Layers.join(" "));' "$DIR/manifest.json"); do
  if tar -tf "$DIR/$LAYER" 2>/dev/null | grep -q '^app/'; then
    tar -xf "$DIR/$LAYER" -C "$DIR" app 2>/dev/null || true
  fi
done
find "$DIR/app" -type f -exec sha256sum {} \; | sort -k2
echo '--- constants in 2026-09-06 policy:'
grep -c 'ZOO_EVIDENCE_BUDGET_PARTITION\|ZOO_CI_SYNTHESIS_POLICY\|ZOO_RUNTIME_INSPECTION_POLICY\|ZOO_PROMPT_CHANGE_TRIGGER\|ZOO_LIFECYCLE_WITNESS_CLASSES\|ZOO_MUTATION_TIMEOUT_CONCENTRATION' "$DIR/app/prompts/zoo_review_policy.ts" || true
echo '--- features present in 2026-09-06 policy (sample):'
grep -n 'hash-object\|protective\|MAX_ZOO_REVIEW_EVIDENCE_UNITS' "$DIR/app/prompts/zoo_review_policy.ts" | head -8
