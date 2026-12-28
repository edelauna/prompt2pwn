---
description: Run the validated multi-review workflow for a local branch or GitHub pull request
argument-hint: target=<base-ref-or-github-pr-url> [goal="..."] [focus="reviewer,..."]
mode: code
---

Parse the trailing text with this grammar before anything else. Keys: `target`,
`goal`, `focus` (case-sensitive, no duplicates, no unknown or empty keys, every
token must be keyed). Values must be non-empty, and `goal` must contain at least
one non-whitespace character: an unquoted token (printable ASCII, no spaces or
quotes) or a JSON-style double-quoted string (escapes: `\"`, `\\`, `\/`, `\b`,
`\f`, `\n`, `\r`, `\t`, `\uXXXX`). Pairs are `key=value` separated by one or
more ASCII spaces, with optional leading or trailing ASCII spaces; `target`
defaults to `origin/main`. Reject unkeyed input, unterminated quotes, invalid
escapes, raw control characters, and whitespace-only goals.

Valid: `target=main goal="verify login" focus=security-privacy` ·
`target=https://github.com/owner/repo/pull/123 goal="fix \"x\""` Invalid:
`review this` (unkeyed) · `target=` (empty) · `target=a target=b` (duplicate) ·
`goal="open` (unterminated) · `foo=1` (unknown key) · `goal="   "`
(whitespace-only)

On any grammar violation: stop before any MCP call and report the violation; do
not guess or repair the input.

Otherwise call the MCP tool `get_parallel_code_review_workflow` with parsed
`target`, `goal`, and `focus`, then execute its returned Zoo-specific workflow
as authoritative. If the tool or server is unavailable, stop with a prerequisite
error; do not embed or improvise a stale workflow.

Preserve all approvals. Never auto-approve shell, Git, filesystem, network, or
MCP mutations.
