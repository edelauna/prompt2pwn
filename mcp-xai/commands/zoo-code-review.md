---
description: Run the fast, CI-complementary lightweight code review workflow for a local snapshot or GitHub PR
argument-hint: [target=<base-ref-or-github-pr-url>] [goal="..."]
mode: review
---

Parse the trailing text with this grammar before anything else. Keys: `target`,
`goal` only (case-sensitive; no duplicates, unknown, empty, or unkeyed tokens).
Values must be non-empty, and `goal` must contain at least one non-whitespace
character: an unquoted token (printable ASCII, no spaces or quotes) or a
JSON-style double-quoted string (escapes: `\"`, `\\`, `\/`, `\b`, `\f`, `\n`,
`\r`, `\t`, `\uXXXX`). Pairs are `key=value` separated by one or more ASCII
spaces, with optional leading or trailing ASCII spaces; `target` defaults to
`origin/main`. Reject unkeyed input, unterminated quotes, invalid escapes, raw
control characters, whitespace-only goals, and any `focus` key.

Valid: `target=main goal="verify login"` ·
`target=https://github.com/owner/repo/pull/123 goal="fix \"x\""` Invalid:
`review this` (unkeyed) · `target=` (empty) · `target=a target=b` (duplicate) ·
`focus=security-privacy` (unknown key here) · `goal="open` (unterminated)

On any grammar violation: stop before any MCP call; do not guess or repair the
input.

Otherwise call the MCP tool `get_zoo_code_review_workflow` with parsed `target`
and `goal`, then execute its returned lightweight workflow as authoritative. It
synthesizes exact-SHA CI evidence instead of trusting green conclusions, may
call the read-only `inspect_zoo_runtime_state` helper once when persistence
boundaries are in scope, complements CI, never replays CI-owned checks, and
never delegates to subagents. If the tool or server is unavailable, stop with a
prerequisite error; do not embed or improvise a stale workflow.

Preserve all approvals. Never auto-approve shell, Git, filesystem, network, or
MCP mutations.
