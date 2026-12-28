# Review workflow comparison evaluation (served vs current local)

Controlled evidence-packet review evaluation. Not a full end-to-end agent review.

## Date and authorization

- Date: 2026-10-10 (UTC).
- Bounded evaluation authorized by the user before the run.

## Question

Does the review workflow variant change review outcomes, when the same frozen
evidence packets and the same base reviewer instructions are reviewed by the
same model?

## Variants

| Variant | Source | Bytes | SHA-256 (prefix) |
| --- | --- | --- | --- |
| served | `get_zoo_code_review_workflow` captured from live MCP `http://127.0.0.1:1337/mcp` with target `origin/main` | 18381 | b69e5f23986f2b1d |
| local | `buildZooCodeReviewWorkflow({target:"origin/main"})` rendered from `mcp-xai/prompts/` current working tree | 28213 | bcbd486b2053284e |

Captures: `captures/served_workflow.md`, `captures/current_local_workflow.md`.
The served capture is the older, shorter revision (flat 10-unit budget, no
runtime-introspection phase). The local capture is the current compressed
revision (13-unit hard-partitioned budget, introspection phase).

Third variant (prior uncompressed local): excluded. Git history contains no
captures of any `mcp-xai/prompts/` revision (path untracked; `git log --all`
for the path is empty), so no exact capture with verifiable provenance exists.
Not fabricated.

## Model and endpoint

- Endpoint: `https://api.solheim.ai/v1` (user-stated self-hosted, no cost).
- Model: `qwen3.8-27b` (only model in `/v1/models`).
- The model is a reasoning model. `content` and `reasoning` are separate
  fields; `reasoning_tokens` are reported inside `usage`. `enable_thinking`
  is accepted but does not disable reasoning on this deployment, so default
  behavior is used.

## Protocol

- Each request: identical base system instructions + one variant workflow
  (verbatim) + one frozen packet. Nothing else differs between variants.
- Packets: 10 sanitized synthetic fixtures (`fixtures.ts`), each a small
  repo-shaped diff plus snapshot metadata; no real code, no credentials.
- Reference decisions frozen in `references.json` before any evaluation
  request (frozen_at 2026-10-10T15:28:00Z; first eval request later).
- Order: case order shuffled with a fixed seed (20261010); within each case,
  repetition 1 runs served first, repetition 2 runs local first, to cancel
  position effects.
- 40 evaluation requests: 2 variants x 10 cases x 2 repetitions.

## Bounds

- Max 60 top-level model requests total including smoke probes. Planned:
  3 probes + 40 evaluation requests = 43. Hard cap enforced.
- Output cap: 4096 tokens (inside the authorized 2048-4096 band), chosen
  before the run because reasoning tokens consume the cap; uniform for all
  evaluation requests.
- Per-request timeout: 90 s. Concurrency: 2. Global ceiling: 20 minutes.
- Stop rules: 3 consecutive failures, context-limit error, deadline, or
  request budget.

## Metrics

Deterministic bookkeeping (usage, latency, finish reason, parse status,
prompt hash) is recorded per request in `results/results.jsonl`. Detection,
false positives, grounding, and variability are adjudicated against the
frozen references. Adjudication is single-agent (the orchestrating model),
not blinded independent human review.

## Security

- The API key was staged at `/tmp/slh_key` (mode 600), read into memory at
  run start, sent only in the Authorization header, scrubbed from every
  written byte, and deleted after the run. It appears in no file here.
- The MCP session for capture was stateless (no session id issued); no
  session secrets are stored.
