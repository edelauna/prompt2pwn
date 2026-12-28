#!/bin/sh
# Forensic: extract /app/prompts/zoo_review_policy.ts from rollback image
# tags via docker save + tar. No container is created or run.
set -eu
BASE=/tmp/prompt2pwn-forensics
for TAG in rollback-20260905 rollback-20260906 rollback-20260922; do
  DIR="$BASE/$TAG.d"
  mkdir -p "$DIR"
  docker save "edelauna/mcp-xai:$TAG" -o "$BASE/$TAG.tar"
  tar -xf "$BASE/$TAG.tar" -C "$DIR"
  # manifest.json lists layer tars in order; walk in order, extract the file
  # from the last layer that contains it.
  FOUND=""
  for LAYER in $(deno eval 'const m=JSON.parse(Deno.readTextFileSync(Deno.args[0]));console.log(m[0].Layers.join(" "));' "$DIR/manifest.json"); do
    if tar -tf "$DIR/$LAYER" 2>/dev/null | grep -q '^app/prompts/zoo_review_policy.ts$'; then
      FOUND="$DIR/$LAYER"
    fi
  done
  if [ -n "$FOUND" ]; then
    tar -xf "$FOUND" -C "$DIR" app/prompts/zoo_review_policy.ts
    sha256sum "$DIR/app/prompts/zoo_review_policy.ts"
    wc -c "$DIR/app/prompts/zoo_review_policy.ts"
  else
    echo "$TAG: zoo_review_policy.ts NOT FOUND in any layer"
  fi
  rm -f "$BASE/$TAG.tar"
done
