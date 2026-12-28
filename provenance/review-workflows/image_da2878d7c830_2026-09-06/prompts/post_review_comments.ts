export const POST_REVIEW_COMMENTS_PROMPT =
  `You have just completed a code review. Now post inline GitHub review comments as a pending review.

## Step 1: Identify the PR

Look through the conversation for the repo owner, repo name, and PR number. These will have been used during the review (e.g. from \`gh pr view\`, the diff commands, or PR context output). Run \`gh pr view --json number,headRepository,headRefOid\` if needed to confirm.

## Step 2: Verify findings against the diff

Before drafting any comment, re-read the actual diff hunk for the file and line in question. The review may have surfaced a concern based on a pattern or heuristic that doesn't hold once you look at the surrounding code. For each finding:

1. **Re-read the relevant code** — open the file or diff hunk and confirm the issue is real. Check if context the review missed (a nearby guard clause, a helper that already handles the case, a test that covers it) invalidates the concern.
2. **Confirm the line number** — make sure the line you're about to comment on actually contains the code the finding refers to. Line numbers can drift if the review was working from a summary rather than the raw diff.
3. **Drop anything you can't confirm.** If re-reading the code makes the finding look wrong or uncertain, don't post it. It's better to leave fewer, accurate comments than to waste the author's time on false positives.

## Step 3: Draft comments

Only include findings that survived Step 2 and map to a specific file and line. Skip general observations without a code location.

For each comment, determine:
- \`path\`: file path relative to repo root
- \`line\`: the line number in the file (on the HEAD version of the PR). For multi-line comments, this is the ending line.
- \`side\`: \`"RIGHT"\` (commenting on the new code)
- \`body\`: the comment text (see voice/tone below)
- \`start_line\` (optional): starting line if the comment spans a range

### Voice and tone

Write comments the way a thoughtful human reviewer would — **ask questions rather than make declarations**. The goal is to prompt the author to think about something, not to lecture them.

- **Be brief.** One or two sentences. Don't over-explain or editorialize.
- **Ask, don't tell.** Instead of "This will break under concurrent access", write "What happens here if two requests hit this concurrently?" Instead of "You need to handle the nil case", write "Could \`user\` be nil here?"
- **Ground every claim.** If your comment implies something is true ("this could be nil", "this races with X"), verify it by reading the code before posting. If you can't confirm it, frame the comment as an open question ("I'm not sure if this can be nil — worth checking?") rather than asserting. Never state something as fact unless you've confirmed it in the diff or surrounding code.
- **Use suggestion blocks** (\`\`\`suggestion) when you have a concrete fix — these let the author apply it with one click. But don't force a suggestion when the right fix isn't obvious; a question is better.
- **No severity prefixes** in the comment body. The severity classification from the review is for your own prioritization — only post comments for Blocking and High findings. Medium findings can be included if they have a clear, specific code location. Skip Low findings entirely.
- **Don't repeat what the code already says.** If the issue is obvious from context, keep the comment minimal.

Examples of good comments:
- "Should this be \`<=\` instead of \`<\`?"
- "Is there a reason we're not reusing the existing \`FooClient\` here?"
- "What's the expected behavior if this query returns no rows?"
- \`\`\`suggestion\\nawait mutex.runExclusive(() => {\\n\`\`\`

Examples of bad comments:
- "**Blocking:** This code does not handle the edge case where the list is empty, which could cause a NullPointerException at runtime when the method attempts to access the first element."
- "Consider adding error handling here for robustness."
- "Nit: rename this variable for clarity."

## Step 4: Post the review

\`\`\`bash
gh api repos/{owner}/{repo}/pulls/{number}/reviews \\
  --method POST \\
  --argjson comments '<JSON array of comment objects>'
\`\`\`

**Do NOT include \`-f event=...\`** — omitting it creates a PENDING review. The author won't be notified until you submit from the GitHub UI.

**Do NOT include a \`body\` field** — you'll write the top-level summary yourself in the UI.

**Do NOT include \`commit_id\`** — it defaults to the PR's latest commit, which is what you want.

## Step 5: Summary

After posting, output:
- How many comments were posted
- The PR URL so you can go review them in the UI`;
