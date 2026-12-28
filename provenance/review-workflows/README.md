# Review-workflow provenance snapshot

Durable working-tree snapshot of the Zoo Code review-workflow sources,
recovered image sources, renders, and audit. Captured 2026-10-25 before any
reconciliation edit; the reconciliation delta is recorded separately.

## Durability status (read this first)

This directory is a working-tree artifact. Git protects it only after a
commit is made. At capture time every file here is untracked; untracked
files are not covered by Git history, by any remote, or by `git stash`.
The outstanding durability action is:

```
git add provenance/ mcp-xai/prompts/
git commit -m "preserve review-workflow provenance; restore Sep6 safeguards"
```

Stage only these paths. Do not stage unrelated in-progress work
(`.mcp.json`, `evals/`, `ctf-repl/`, modified root files).

## Layout

- `current_local/` — allowlisted live-workspace sources as of the Phase 1
  capture (pre-reconciliation): prompt sources, tools, adapters, commands,
  mode, tests, server, deno.json/lock, Dockerfile, and the eval harness.
  This copy is intentionally the PRE-edit state and is not refreshed.
- `image_ac800c5e893f_2026-09-22/` — recovered sources of the running server
  image (`edelauna/mcp-xai:latest`, container `mcp-xai-global`). The image
  app tree minus the unrelated `ctf.ts`.
- `image_da2878d7c830_2026-09-06/` — intermediate rollback sources. The tag
  `rollback-20260922` is misleading: the image was created 2026-09-06.
- `renders/prior/` — forensic render scripts and outputs produced from the
  recovered sources earlier (image render, local render, live SSE recheck).
- `renders/local_before/` — current-builder renders of the pre-reconciliation
  workspace (7 prompt-family variants with fixed builder arguments).
- `renders/local_after/` — the same 7 variants after reconciliation. Only the
  two `zoo-light-*` variants changed; all other families are byte-identical.
- `prior_forensics/` — the earlier extraction scripts and the
  Sep22-image-vs-local diffs they produced (kept for audit trail).
- `audit/` — this reconciliation's diffs (Sep6-vs-local, Sep6-vs-Sep22) and
  `safeguard-matrix.md` (the bidirectional safeguard matrix).
- `MANIFEST.json` + `MANIFEST.sha256` — Phase 1 preservation manifest:
  SHA-256, bytes, and origin for every captured file, observed image
  metadata (IDs, created dates, tags, COPY layers via `docker history`),
  git state, and the durability note above.
- `MANIFEST.after-reconciliation.json` + `.sha256` — post-reconciliation
  manifest over the preserved copies (hashed in place, origins per the
  Phase 1 manifest) plus the full render inventory.
- `capture_manifest.ts` — reproducible capture script (see below).

## Source recovery and verification

The image source sets were extracted with `docker save` plus a
`manifest.json` layer walk, never by running a container. After the elapsed
time both forensic extractions were re-extracted from the pinned image IDs
and compared byte-for-byte: both matched. The pinned IDs:

- `sha256:ac800c5e893fbd8f45eb443f38706353f9188a15b43b03729f6bc5c6362d56f8`
  (`edelauna/mcp-xai:latest`, created 2026-09-22T02:07:38Z, serving)
- `sha256:da2878d7c83099a199f58366dedbc9dea3420f00b825fee6ac5f7bfed7667319`
  (`edelauna/mcp-xai:rollback-20260922`, created 2026-09-06T19:58:36Z)
- `sha256:698e7166e735...` (tag `rollback-20260906`, created 2026-09-05) and
  `sha256:9a06b953f0d9...` (tag `rollback-20260905`, created 2026-09-03) are
  observed in the manifest for reference; they were not audited here.

If `/tmp/prompt2pwn-forensics` is gone, the copies in this directory are the
remaining durable source; their provenance is the verification recorded in
`MANIFEST.json`. No ancestry proof beyond these hashes is claimed.

## Reproducible capture

```
deno run --allow-read --allow-write --allow-run \
  provenance/review-workflows/capture_manifest.ts --label local_before
```

Full-capture mode re-copies the allowlist from the workspace and the
forensic extractions and rewrites `MANIFEST.json`. Use it only for a fresh
preservation. To re-render and re-hash without touching preserved copies:

```
deno run --allow-read --allow-write --allow-run \
  provenance/review-workflows/capture_manifest.ts --no-sync \
  --label local_after --manifest-base MANIFEST.after-reconciliation
```

Render families and builder arguments (same adapter for every comparison):
`buildZooCodeReviewWorkflow({ target })` (light), `buildZooParallelCodeReviewWorkflow({ target })`
and `buildParallelCodeReviewPrompt({ target })` (deep and legacy variants),
`buildPostReviewCommentsWorkflow([{ target }])`. Targets: `origin/main`
(branch variant) and the canonical PR-6 URL (PR variant).

## Future image provenance

1. Build with the repo Dockerfile: `docker build -t edelauna/mcp-xai:<tag> mcp-xai/`.
2. Record immediately: `docker image inspect --format '{{.Id}} {{.Created}}' edelauna/mcp-xai:<tag>`
   and the digest from `docker images --digests`, into a manifest like this one.
3. After any prompt-source change, re-run the capture in `--no-sync` mode and
   diff the render hashes per family; every prompt family must be accounted
   for before deploying an image that serves it.
4. Compare served vs builder output with the eval harness
   (`evals/review-workflow-eval/`) before replacing the running container.

## Secret hygiene

Snapshot contents are code, prompts, diffs, and hashes only. A credential
pattern scan over this directory (key forms, provider tokens, AWS/GitHub/Slack
tokens, private key blocks, bearer headers) reports zero matches. Never copy
`.mcp.json`, `workspaces/`, or evaluation outputs into this directory.
