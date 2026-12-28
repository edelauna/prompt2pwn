---
description: Post confirmed review findings as inline GitHub comments in a PENDING review (never submitted)
argument-hint: [target=<github-pr-url>]
mode: review
---

Parse the trailing text with this grammar before anything else. Key: `target`
only (case-sensitive; no duplicates, unknown, empty, or unkeyed tokens). The
value is a GitHub PR URL, an unquoted token or a JSON-style double-quoted
string. Empty input is valid: the PR is then resolved from the completed review
earlier in this conversation. Findings are never command arguments.

Valid: `` (omitted) · `target=https://github.com/owner/repo/pull/123` Invalid:
`post these comments` (unkeyed) · `target=` (empty) · `target=main` (not a PR
URL) · `goal="..."` (unknown key)

On any grammar violation: stop before any MCP call; do not guess or repair the
input.

Otherwise call the MCP tool `get_post_review_comments_workflow` with the parsed
`target` (omit it for empty input), then execute its returned workflow as
authoritative. Its contract is PENDING-only: one approval-gated mutation that
creates a PENDING review and never submits, approves, requests changes,
dismisses, or publishes. The `review` mode supplies the command and MCP access
this command needs and grants no file-edit access; never edit repository files.
If the tool or server is unavailable, stop with a prerequisite error; do not
improvise the workflow.

Preserve all approvals. Never auto-approve shell, Git, filesystem, network, or
MCP mutations.
