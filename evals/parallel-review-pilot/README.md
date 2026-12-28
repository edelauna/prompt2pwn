# Parallel review pilot

Render both prompts from immutable commits without using the running MCP server.
Pass full commit SHAs and use a new output directory.

```sh
deno run --cached-only --allow-read --allow-write --allow-run=git \
  evals/parallel-review-pilot/render.ts /tmp/parallel-render \
  "$BASELINE_SHA" "$CANDIDATE_SHA" "$PR_URL_1" "$PR_URL_2" "$PR_URL_3"
```

The manifest identifies each prompt by source revision and SHA-256. The renderer
rejects any case with identical prompt text. It does not run a model, fetch PR
data, or score findings.

## Before running trials

- Freeze the exact base and head commits for each case and export the reviewable
  snapshot and diff. Include a clean case, a data-contract change, and a prompt
  change. Keep human review comments, later fixes, and the answer key outside
  the trial input.
- Give each of the 12 trials a fresh environment and the same model, tools, and
  evidence. Ensure the environment cannot access shared Git metadata, previous
  findings, model memory, or remote PR comments, including through reviewer
  tasks. Verify these controls before running live trials.
- Record the routing tags, reviewer and skeptic activity, and token totals for
  each run. Give the judge findings with anonymous IDs and keep the revision
  mapping outside the judge input.
- Treat the pilot as a harness and cost check. For the larger run, aggregate
  paired results per PR before estimating uncertainty across PRs.

Evaluation design reference:
[Demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents).

[The pilot manifest](cases.json) pins the baseline and candidate revisions and
three case comparisons. For each case, confirm that `git merge-base BASE HEAD`
returns `BASE`, export the head tree with `git archive`, and capture the patch
with `git diff --no-ext-diff --no-textconv --no-color --binary BASE HEAD`. The
exporter workspace stays outside the trial environment. Pass each trial its case
evidence and one prompt, and keep the manifest and judge materials outside the
trial mount.

## Run one trial

`run_trial.py` needs Python 3.12+, Docker, a local `node:22-bookworm` image, and
a Claude Code executable that runs in that image. Use an already authorized
Claude OAuth file with the same UID as the container user. The file is mounted
read-only and the model's file tools deny reads under its mount directory. Never
place the OAuth file inside the exported case.

```sh
python3 evals/parallel-review-pilot/run_trial.py \
  --archive "$CASE_ARCHIVE" --patch "$CASE_PATCH" --prompt "$RENDERED_PROMPT" \
  --claude "$CLAUDE_EXECUTABLE" --auth-file "$CLAUDE_AUTH_FILE" \
  --model claude-sonnet-5-6 --output "$PRIVATE_TRANSCRIPT"
```

Add `--prepare-only` to validate extraction without invoking Docker or Claude.
Run an isolation probe before the pilot. Check that the parent and delegated
reviewer can read the case patch, cannot read `/pilot-config/settings.json`, and
have no shell, web, or external MCP tools. Give each trial a unique local
transcript path. The workflow uses the exported code and patch in place of its
live Git, CI, and previous-review steps, so report this as an offline pilot.

After a trial finishes, pass its transcript to `metrics.py` to extract token
counts, reported list cost, tool calls, and delegation descriptions without
printing findings. The token totals use Claude's per-model usage so they include
delegated calls. Prepare a separate findings-only packet for the blind judge.

Pass `--expected-model claude-sonnet-5-6` to `metrics.py` to audit transcript
metadata as well. Review any model mismatch, unexpected tool, configured MCP
server, web search, or outside-case file read before including the trial in the
analysis. This is a retrospective check alongside the isolation probes.

Use `run_pilot.py` for the full serial matrix. Arrange the private run root with
case archives and patches under `evidence/`, the renderer output under
`prompts/`, and an `evidence.sha256` manifest with entries for each archive and
patch. The driver verifies archive commit IDs and evidence and prompt checksums
before starting. Use `--plan-only` to verify inputs without model calls.

```sh
python3 evals/parallel-review-pilot/run_pilot.py "$PRIVATE_RUN_ROOT" \
  --claude "$CLAUDE_EXECUTABLE" --auth-file "$CLAUDE_AUTH_FILE"
```

If the worker exits early, inspect the previous attempt and confirm it is
terminal before using `--continue-existing`. The driver preserves previous
attempts and starts only the unassigned trials. Keep `judge/trial-map.jsonl`
private until after judging.
