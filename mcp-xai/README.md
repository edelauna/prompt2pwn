# MCP-XAI Server

Model Context Protocol (MCP) sidecar for Prompt2Pwn. Bridges xAI models to
external tools: web search, Sourcegraph code search, Twitter.

## Features

- Web search (domains filter).
- Sourcegraph: code search, defs, refs, commits.
- Twitter search.
- Image/video understanding.

## Build & Run

```sh
docker build -t mcp-xai .
docker run -p 1337:1337 --env XAI_API_KEY=... mcp-xai
```

Or dev:

```sh
cd mcp-xai
deno run --allow-net --allow-env server.ts
```

### Image smoke checks

- [`dockerfile_packaging_test.ts`](dockerfile_packaging_test.ts) (always on)
  statically proves the [Dockerfile](Dockerfile) copies the full `server.ts`
  module graph before `deno cache server.ts`, so clean builds cannot regress.
- `deno task smoke:docker` (opt-in: requires Docker and
  `MCP_XAI_DOCKER_SMOKE=1`) performs a `--no-cache` image build, boots the
  container on a random host port, and drives the production `/mcp` endpoint
  through a full MCP handshake (health, initialize, `tools/list`, `tools/call`).

## Integration

Used by Goose via docker-compose.yml, which publishes the container on host
loopback port 1337. The explicit `127.0.0.1` binding keeps loopback publication
working when Docker runs in a nested namespace. This workspace's `../.mcp.json`
therefore points host-side Zoo/IDE clients at `http://127.0.0.1:1337/mcp` —
never the Docker-internal `http://mcp-xai:1337/mcp`, which only resolves inside
the compose network. Configs generated _inside_ containers keep using the
internal service name. `.mcp.json` contains no secrets;
[`mcp_project_config_test.ts`](mcp_project_config_test.ts) enforces
host-reachability, the Compose port match, and the secret-free contract. The
production registration path is exercised without starting the HTTP server by
[`server_integration_test.ts`](server_integration_test.ts) against the exported
`createMcpServer()` factory.

## Zoo Code global review command

The canonical command source in this repository is
[`commands/parallel-code-review.md`](commands/parallel-code-review.md). The
command is installed user-globally — not per workspace — into the Roo-compatible
global commands directory (`~/.roo/commands/`; on this host the verified
absolute location is `/home/dev/.roo/commands/`). Install or update it
atomically with:

```sh
install -D -m 644 mcp-xai/commands/parallel-code-review.md ~/.roo/commands/parallel-code-review.md
```

After installing or updating the file, reload Zoo Code command discovery (reload
the window or restart the extension), then invoke one of:

```text
/parallel-code-review target=origin/main
/parallel-code-review target=https://github.com/owner/repo/pull/123 goal="verify the quoted behavior"
/parallel-code-review target=main focus="security-privacy,correctness-contract"
```

Supported focus names are `code-clarity`, `correctness-contract`,
`security-privacy`, `scope-drift`, `best-practices`, `performance`,
`test-quality`, `mutation-resistance`, `documentation`, `dead-code`,
`llm-security`, `history-regression`, `observability`, `state-mutation-safety`,
and `scope-and-structure`. The command requires the configured MCP server to
expose the read-only `get_parallel_code_review_workflow` tool. Installing the
command globally does not globalize MCP configuration: each workspace must
configure the server itself via `.mcp.json` or the Zoo Code MCP UI, unless the
host's global MCP settings already register it — on this host Zoo Code's global
extension storage (`mcp_settings.json`) already registers the `search` server at
`http://localhost:1337/mcp`. The tool returns the workflow; Zoo executes
reviewer delegations sequentially because each `new_task` call must be made
alone.

### Trailing-text grammar

The canonical
[`commands/parallel-code-review.md`](commands/parallel-code-review.md) defines
the grammar: `key=value` pairs for `target`, `goal`, `focus`, separated by one
or more ASCII spaces with optional leading/trailing ASCII spaces; values are
unquoted tokens or JSON-style double-quoted strings with JSON escapes, and a
provided `goal` must contain at least one non-whitespace character.
Unknown/duplicate/empty keys, unkeyed input, whitespace-only goals, unterminated
quotes, invalid escapes, and control characters are rejected before any MCP
call. The reference implementation is [`command_args.ts`](command_args.ts),
exercised by
[`parallel_code_review_command_test.ts`](parallel_code_review_command_test.ts).

### Accepted targets

- A conservative branch/ref (check-ref-format style, ASCII only) such as `main`
  or `origin/main`, or an exact 40-hex commit SHA. Abbreviated SHAs,
  `HEAD`/pseudorefs, ranges (`..`), reflog (`@{`) and revision operators (`^`,
  `~`, `:`), refspecs, whitespace/controls, and shell metacharacters are
  rejected. Generated shell commands double-quote the validated target
  everywhere.
- GitHub PR URLs, canonicalized to the base
  `https://github.com/OWNER/REPO/pull/N` before rendering: a trailing slash, a
  `/files`, `/commits`, or `/checks` view tail, plus a benign query/fragment,
  are tolerated; unrelated suffixes and injection/control characters are
  rejected.

The tool schema and the Zoo workflow builder enforce these bounds independently
of each other (`MAX_TARGET_LENGTH` 512, goal 8000 characters, catalog-bound
focus);
[`parallel_code_review_zoo_test.ts`](prompts/parallel_code_review_zoo_test.ts)
and [`parallel_code_review_tool_test.ts`](parallel_code_review_tool_test.ts)
include adversarial size tests proving error responses stay bounded and no huge
workflow is generated.

## Zoo Code lightweight review command (`/zoo-code-review`)

The canonical source is
[`commands/zoo-code-review.md`](commands/zoo-code-review.md). The two review
commands are complementary, not interchangeable:

- `/zoo-code-review` — fast, CI-complementary local semantic review: one parent
  agent reviews the exact local snapshot itself (no subagents), inspects and
  synthesizes exact-head CI evidence instead of replaying it or trusting green
  conclusions, may run one read-only runtime-state introspection helper call
  when persistence boundaries are in scope, and runs at most one targeted
  validation. Verdicts: `REVIEW-ONLY PASS`, `VALIDATED PASS`, `FAIL`,
  `INCONCLUSIVE`, `ESCALATE`; deep uncertainty escalates to
  `/parallel-code-review`.
- `/parallel-code-review` — deep multi-persona sequential review with 15
  reviewer subagents, skeptic/completeness validation, and a persistent findings
  cache.

### CI evidence synthesis (Phase 4 of the lightweight workflow)

Phase 4 is named "Inspect and synthesize CI evidence". It never reduces a run to
its final conclusion. A green exact-SHA conclusion cannot erase warnings,
advisory summaries, incomplete runs, mutation survivors, no-coverage mutants,
timeout concentration, ignored exclusions, or bounded-model limitations. The
semantics are structured data in
[`prompts/zoo_review_policy.ts`](prompts/zoo_review_policy.ts) and covered by
decision-table tests in
[`prompts/zoo_review_policy_test.ts`](prompts/zoo_review_policy_test.ts):

- Mutation classes: killed is supporting only; isolated timeouts are supporting;
  concentrated timeout evidence (more than 10 timeouts, or more than 15 percent
  of reported mutants when the artifact reports at least 20) is inconclusive;
  survivors relevant to changed behavior and not equivalent are findings;
  no-coverage mutants over changed executable behavior are coverage findings;
  ignored mutants need their bounded exclusion reason and never count as
  success; no mutants is neutral; a missing artifact or summary is unavailable,
  never a failure; an advisory incomplete run or generation failure is a
  coverage gap, never an automatic code failure.
- Lifecycle/model-check witness classes: `production-backed-bounded`,
  `abstract-bounded`, `known-unsafe-witness`, `proxy-partial`, `planned-only`,
  `type-static-convention`. Every claim must state its bounds and its production
  relationship. New violations, changed witness classes, lost reachability, or
  state-budget exhaustion cause FAIL or ESCALATE. An unchanged known-unsafe
  witness is not a new finding but forbids a proof claim.
- Summaries and warnings are inspected first. Bounded artifact detail is fetched
  only for relevant gaps, truncation, or incomplete evidence, scoped to changed
  packages and lines, with relevant mutant detail capped and the remaining count
  summarized.
- The report carries a `CI evidence synthesis` output section and states every
  evidence source recorded as unavailable.

### Runtime-state introspection helper (`inspect_zoo_runtime_state`)

The MCP tool [`zoo_runtime_inspection_tool.ts`](zoo_runtime_inspection_tool.ts)
wraps the read-only core in
[`zoo_runtime_inspection.ts`](zoo_runtime_inspection.ts). It is read-only,
idempotent, bounded, and closed-world: it inspects only approved metadata
concepts under stable Zoo Code and VS Code Server state roots (recent log-root
recency, settings-file existence and parseability without values, the task index
and per-task file metadata, and current-session correlation), enforces
allowlists, regular-file and no-symlink checks, traversal prevention,
recent-candidate limits, entry/file/byte limits, and redacted output, and never
mutates or repairs state. Results carry `current`, `stale`, `ambiguous`, or
`unavailable` reliability labels. It never reads or returns content from
`api_conversation_history.json`, `ui_messages.json`, `history_item.json`,
transcripts, message bodies, prompts, responses, tool arguments, terminal
output, environment values, credentials, tokens, endpoint values, secret
storage, databases, caches, VS Code History, or unrelated workspace storage;
[`zoo_runtime_inspection_test.ts`](zoo_runtime_inspection_test.ts) proves with
temporary fixtures and recorded opens that excluded files are never opened and
their content never returned. The user-home root is injectable
(`ZOO_STATE_HOME_ROOT` or the injectable parameter) for tests; production
derives it safely from `HOME`. The review workflow calls the helper at most
once, only when the changed behavior concerns persistence boundaries, counts the
call as one evidence unit, and treats unavailable state as a coverage gap only
when no other evidence covers an applicable boundary. The container runtime gets
`--allow-read` for this helper; state roots are reachable only where a
deployment mounts them, and everywhere else the helper reports unavailable.

MCP prerequisite for both: the configured MCP server must expose the
corresponding read-only tool — `get_zoo_code_review_workflow` or
`get_parallel_code_review_workflow` (endpoint setup in the Integration section
above). If the tool is unavailable, the commands stop with a prerequisite error
instead of improvising.

Install or update both user-globally with:

```sh
install -D -m 644 mcp-xai/commands/zoo-code-review.md ~/.roo/commands/zoo-code-review.md
install -D -m 644 mcp-xai/commands/parallel-code-review.md ~/.roo/commands/parallel-code-review.md
```

The lightweight trailing-text grammar accepts only `target` (default
`origin/main`) and `goal` — there is no `focus` key — using the same `key=value`
rules as the deep command, including the non-whitespace goal requirement
([`command_args.ts`](command_args.ts) `parseZooCodeReviewCommandArgs`, exercised
by [`zoo_code_review_command_test.ts`](zoo_code_review_command_test.ts)). It is
implemented by [`prompts/zoo_code_review.ts`](prompts/zoo_code_review.ts) and
[`zoo_code_review_tool.ts`](zoo_code_review_tool.ts), covered by
[`prompts/zoo_code_review_test.ts`](prompts/zoo_code_review_test.ts) and
[`zoo_code_review_tool_test.ts`](zoo_code_review_tool_test.ts). The lightweight
workflow shares target/goal validation with the deep workflow but nothing else:
separate rendering, no reviewer catalog, no delegation, and no persistent cache.
Its evidence plans, partitioned budget policy (snapshot, CI synthesis, runtime
introspection, and targeted validation reservations, so snapshot collection can
never starve CI synthesis. The hard ceiling is 14 units, including the extra PR
merge-base check. The conditional protective-history query shares the snapshot
reservation and runs only while a snapshot unit remains, else it is reported
unavailable), dirty-fingerprint spec, provenance classifier, CI-synthesis and
mutation/lifecycle decision tables, introspection policy, CI-ownership policy,
and verdict helper are structured, testable objects in
[`prompts/zoo_review_policy.ts`](prompts/zoo_review_policy.ts), rendered into
the workflow.

### Custom review mode (`🔎 Review`) and least-privilege global install

The lightweight command runs in a dedicated least-privilege custom mode. The
canonical source is [`modes/review.yaml`](modes/review.yaml) (slug `review`,
name `🔎 Review`), and its schema mirrors the custom-mode YAML verified against
the installed Zoo Code 3.80.1 extension: root key `customModes`; required
`slug`/`name`/`roleDefinition`; group identifiers limited to `read`, `edit`,
`command`, `mcp`, `modes` (`browser` is silently dropped from custom modes). The
mode grants exactly `read`, `command`, and `mcp` — no `edit` group, so the
reviewer has no file-modification tools — and narrows MCP to the read-only
`search` server via the runtime-enforced `allowedMcpServers` field.
`switch_mode`/`new_task` are always-available at the platform level in 3.80.1,
so the mode's `roleDefinition`/`customInstructions` explicitly prohibit
delegation, all source/configuration edits, checkout/stash/clone/reset,
dependency installs, snapshot updates, cache writes, broad CI reruns, and more
than one targeted validation, and require preserved approvals plus a final
evidence-scoped verdict. The mode stays deliberately small: the workflow
returned by `get_zoo_code_review_workflow` remains authoritative and is not
duplicated in the mode.

Install or update the mode, both `mode: review` commands, and the self-contained
pending-review mutation helper transactionally with the installer. It plans
every artifact and reads each destination before the first write, validates the
merged YAML before and after writing, keeps every unrelated mode and root key,
backs up any changed file to a timestamped `.bak.*` beside the original, writes
via temp-file-plus-rename, sets `custom_modes.yaml` to mode 0600, and verifies
each destination byte-for-byte. On any verification failure it restores every
changed destination (created files are removed). Setting
`MCP_XAI_INSTALL_FAULT_AT=<n>` aborts after the n-th committed write and
triggers the same full restoration, which the tests exercise for every commit
point:

```sh
deno run --allow-read --allow-write --allow-env mcp-xai/install_review_mode.ts
```

The installer covers `/zoo-code-review`, `/post-review-comments`, and the
pending-review helper at the fixed path
`$HOME/.local/bin/pending_review_mutation.ts` (deliberately not configurable:
the workflow text embeds this exact path, so relocation would disconnect the
generated instructions); the deep `/parallel-code-review` stays in `code` and is
never touched. The mode text explicitly authorizes both review workflows (the
role, capability boundaries, and the approval-gated staging call plus the one
helper run), so installing the custom mode makes both commands switch into
`🔎 Review` automatically. Install the mode before relying on either command —
the command files alone do not create the mode. After installing or updating any
file, reload the Zoo Code UI (Developer: Reload Window, or restart the extension
host) so mode and command discovery pick up the changes; a stale session may
keep running the old command/mode wiring. Tests never depend on the mutable
global files: `deno task
test:review-workflows` validates the canonical sources
only ([`install_review_mode_test.ts`](install_review_mode_test.ts) exercises the
installer against temporary directories), and the global-file equivalence check
is opt-in via `ZOO_HOST_INTEGRATION=1` (`review_mode_test.ts`).

## Review workflow design rationale (documentation only)

The executable workflows carry instructions only. This section keeps the design
rationale that used to ride inside the prompts, so the reasoning stays available
without spending runtime tokens.

Risk routing: the review workflows are intentionally risk-routed, not
exhaustive-by-default. General code review guidance favors focused, digestible
changes and the dimensions that matter for the change: design, functionality,
complexity, concurrency, tests, consistency, comments that explain why,
maintainability, and integration. Specialized reviewers fire only when the diff
creates the corresponding risk surface. Slicing diffs, gating expensive
reviewers, and validating findings before surfacing them reduces false positives
and avoids training maintainers to ignore automated review output.

Structure review: large or mixed changes trigger structure review because review
quality degrades as cognitive load increases. Line-count thresholds are
reviewability heuristics, not claims that smaller changes always merge faster.

Escalation surfaces: security, state-mutation, observability, and LLM-safety
reviewers are routed only when the diff touches relevant attack surface or
runtime behavior. This keeps ordinary changes cheap while it still escalates
deeply for auth, user input, persistence, retries, migrations, external calls,
background jobs, prompt templates, tools, or agent loops.

Formal exploration: bounded model checking verifies the modeled abstraction, not
automatic conformance of production code. Persistent-workflow review therefore
pairs bounded model checking with an explicit implementation correspondence map,
artifact authority and durability assumptions, typed load outcomes, lost-update
prevention, deterministic read-only replay, crash-safe effect delivery,
idempotency, exact-intent authorization, and risk-capable implementation
evidence. Mechanisms stay conditional on the repository's platform, protocol,
consistency contract, and failure model.

Provenance of the patterns: the strongest claims (diff slicing,
security-on-attack-surface, state-mutation gating, and skeptic validation) are
grounded in widely documented code review and secure review practice. The
`history-regression` and `state-framing-loop` patterns are engineering judgment
built on standard Git capabilities and distributed-systems correctness
principles, not named industry standards.

Token minimization: reviewer routing is default-deny, each reviewer receives a
sliced diff instead of the full patch, and large slices become compact digests
with targeted read/search follow-up only when detail is needed. The prompt keeps
stable, reusable instructions in one shared prefix and pushes dynamic content
(file lists, diffs, PR metadata, findings, and reviewer outputs) later in the
workflow. Prefix stability is a layout property: a caching benefit exists only
on providers that reuse the exact repeated prefix, and only measured usage can
confirm it. The workflows claim no measured savings. The validator and the
completeness critic receive only the minimum context their job needs, and they
ground follow-up checks through tools on demand. Output contracts are bounded
and structured so subagents return findings instead of essays.

## Pending-review comments command (`/post-review-comments`)

The canonical source is
[`commands/post-review-comments.md`](commands/post-review-comments.md). Run it
after a completed review in the same conversation. It calls the read-only
[`get_post_review_comments_workflow`](post_review_comments_tool.ts) tool and
executes the returned workflow. The frontmatter is `mode: review`: the global
custom `review` mode (`read`, `command`, `mcp` scoped to the `search` server)
supplies the shell and MCP access the workflow needs, and its missing `edit`
group enforces the no-repository-writes rule.

The PENDING-only contract, enforced by
[`prompts/post_review_comments.ts`](prompts/post_review_comments.ts) and its
tests:

- Verify the PR and the exact 40-hex `headRefOid` before anything else.
- Reconfirm each finding against the current diff. Drop unconfirmed, stale,
  low-severity, general, and unlocatable findings. Only RIGHT-side lines.
- Stop with a bounded error when the authenticated user already has a pending
  review on the PR. GitHub's REST API cannot add comments to an existing pending
  review, so reuse is impossible and a second pending review would duplicate
  them.
- Show the exact PR URL, head SHA, and comment count, then ask for explicit
  approval. Approval comes before anything is staged; the staging call touches
  only the server's ephemeral vault, and the review creation is the only GitHub
  mutation.
- Stage the approved comments through the MCP tool
  [`prepare_post_review_comments_payload`](post_review_comments_prepare_tool.ts).
  The tool validates the structured comments, stores them server-side for a
  short TTL (single-use, at most 64 staged payloads), and returns one opaque
  64-hex token plus the target, commit, and comment count. No comment body is
  echoed back and no scratch file is written.
- Create with `POST /repos/{owner}/{repo}/pulls/{number}/reviews`, no `event`
  field, and exactly two top-level fields: `commit_id` (the verified head;
  pinning does not change state) and `comments`. The submit endpoint
  (`/reviews/{review_id}/events`), every event value (`COMMENT`, `APPROVE`,
  `REQUEST_CHANGES`), `gh pr review`, and any PATCH/PUT/MERGE/DELETE are
  prohibited.
- The duplicate-pending-review lookup is bounded: exactly two read-only
  requests, at most 100 entries, no pagination. If the request fails or the page
  may be truncated, completeness cannot be established and the workflow stops
  without mutation.
- Immediately before the POST, the helper re-reads the live PR and requires the
  exact owner/repo/PR identity (`url` included) and `headRefOid`, and refuses to
  mutate on any difference. Between this final read and the POST there is an
  unavoidable interval during which the head can advance; the check and the
  `commit_id` pin narrow that window and cannot close it.
- After creation, the helper performs head-drift detection only: one more
  read-only head read and a warning when the head advanced. It never retries,
  submits, deletes, or corrects.
- Classify the helper's exit codes honestly. Failures strictly before the
  review-creation POST process starts (exit codes 1 through 4) prove that no
  review was created. Every post-start result that cannot prove exact `PENDING`
  state (gh exits nonzero, times out, the result is lost, the response is
  malformed JSON, or the state is missing or wrong) is UNKNOWN (exit 6): the
  review may or may not exist, the mutation is never retried, and read-only
  reconciliation of the authenticated user's pending reviews for the exact PR
  and head runs before any renewed approval or staging. Reconciliation never
  deletes, submits, or creates reviews.
- Verify the response `state` is exactly `PENDING`; treat any other post-start
  result as UNKNOWN (exit 6) with the mandated reconciliation, and mutate
  nothing further.
- Zero surviving comments means no staging call, no helper run, and no review
  creation: report that no pending review was created.

The mutation itself never runs as a shell command. The installed helper
[`post_pending_review_mutation.ts`](post_pending_review_mutation.ts) accepts
only `--token` (the staging token) and `--origin` (the strictly validated base
URL of the MCP server). It retrieves the staged document with exactly one POST
to the server's pending-review payload endpoint, validates the document again,
serializes the API payload with `JSON.stringify` (so quotes, backslashes,
multiline text, control characters, shell syntax, and delimiter-like text stay
byte-exact), spawns `gh` through a fixed argument vector with no shell, and
enforces the PENDING-state contract with distinct exit codes
([`post_pending_review_mutation_test.ts`](post_pending_review_mutation_test.ts)
covers it with adversarial, endpoint, and subprocess tests). The workflow text
embeds no heredoc and no hand-authored payload.

Endpoint security, stated plainly: the payload route lives on the published MCP
listener in [`server.ts`](server.ts) (`createApp()`). Binding a separate
container-loopback listener would be unreachable from the host helper through
Docker's published-port networking, so retrieval is authorized by the opaque
single-use token alone (bearer). That is honest, because a staged payload is
inert data: it carries no credentials and no GitHub authority, and the endpoint
only ever hands the exact validated document back once. Anyone who holds a live
token can read the staged comments once; nothing more. Request bodies are capped
(413 above the limit), malformed requests get generic 400 responses, and
unknown, spent, or expired tokens get a generic 404 that echoes no staged
content.

Token exposure, stated with the same honesty: the token is model-visible, it
travels in the helper command line, and it can enter conversation transcripts,
process listings, command logs, or shell history. No secrecy is enforced for it.
The workflow tells the agent to run the helper through the command-execution
mechanism instead of an interactive shell, which keeps it out of interactive
shell history and reduces exposure without removing it. The token grants
one-time read and consumption of the staged payload and carries no GitHub
authority, which bounds what an exposed token is worth.

Install or update both review commands user-globally in one run with:

```sh
deno run --allow-read --allow-write --allow-env mcp-xai/install_review_mode.ts
```

The trailing-text grammar accepts only `target` (an exact public GitHub PR URL);
empty input is valid and resolves the PR from the completed review
(`command_args.ts` `parsePostReviewCommentsCommandArgs`, exercised by
[`post_review_comments_command_test.ts`](post_review_comments_command_test.ts)).
The pre-existing `post_review_comments` prompt registration keeps working and
serves the same workflow.

## Files

- [`server.ts`](server.ts): MCP server (exports the `createMcpServer()` and
  `createApp()` factories; long-running startup only when run as the main
  module).
- [`command_args.ts`](command_args.ts): slash-command grammar reference parser.
- [`post_review_comments_prepare_tool.ts`](post_review_comments_prepare_tool.ts):
  the `prepare_post_review_comments_payload` staging tool (strict schema,
  bounded summary, no comment bodies echoed).
- [`post_review_comments_payload_store.ts`](post_review_comments_payload_store.ts):
  the bounded TTL single-use vault behind the staging tool and the
  `/internal/pending-review-payload` route.
- [`post_pending_review_mutation.ts`](post_pending_review_mutation.ts):
  self-contained, shell-free mutation helper for the PENDING-only review
  workflow. It accepts only `--token` and `--origin`, is installed verbatim to
  `$HOME/.local/bin/pending_review_mutation.ts` by the installer, and (because
  the vault imports its validators) is also part of the container's `server.ts`
  module graph that the Dockerfile COPYs (`dockerfile_packaging_test.ts`
  enforces that graph).
- [`zoo_runtime_inspection.ts`](zoo_runtime_inspection.ts): the read-only,
  closed-world runtime-state introspection core (injectable filesystem and clock
  surface for tests).
- [`zoo_runtime_inspection_tool.ts`](zoo_runtime_inspection_tool.ts): the
  `inspect_zoo_runtime_state` MCP tool adapter.
- [`install_review_mode.ts`](install_review_mode.ts): transactional user-global
  installer for the `review` mode, both canonical review commands, and the
  mutation helper. Planning and dry-run mutate nothing. Directory creation
  happens in the commit phase and is tracked, rollback removes created
  directories while they stay empty and restores original file modes, and fault
  injection covers every commit point and the verification phase
  (`MCP_XAI_INSTALL_FAULT_AT`, `MCP_XAI_INSTALL_VERIFY_FAULT_AT`).
- [`Dockerfile`](Dockerfile)
- [`test.ts`](test.ts)

See main [README](../README.md), [`CONTRIBUTING.md`](../CONTRIBUTING.md).
