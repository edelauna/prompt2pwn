import {
  assertEquals,
  assertFalse,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { MAX_TARGET_LENGTH } from "./parallel_code_review.ts";
import {
  buildPostReviewCommentsWorkflow,
  DUPLICATE_REVIEW_LOOKUP_MAX_ENTRIES,
  FORBIDDEN_REVIEW_EVENT_VALUES,
  FORBIDDEN_REVIEW_OPERATIONS,
  PENDING_REVIEW_MUTATION_HELPER_INSTALL_PATH,
  PENDING_REVIEW_PAYLOAD_FIELDS,
  PENDING_REVIEW_STAGING_TOOL_NAME,
  POST_REVIEW_COMMENTS_PROMPT,
  PostReviewCommentsInputError,
  validatePostReviewCommentsTarget,
} from "./post_review_comments.ts";
import {
  PENDING_REVIEW_STAGING_TOOL_NAME as REGISTERED_STAGING_TOOL_NAME,
} from "../post_review_comments_prepare_tool.ts";

const WORKFLOW_HEADER = "# PENDING-only inline review comment workflow";

Deno.test("legacy prompt constant stays the default builder render", () => {
  assertEquals(POST_REVIEW_COMMENTS_PROMPT, buildPostReviewCommentsWorkflow());
  assertStringIncludes(POST_REVIEW_COMMENTS_PROMPT, WORKFLOW_HEADER);
});

Deno.test("the staging tool name in the workflow matches the registered tool", () => {
  assertEquals(
    PENDING_REVIEW_STAGING_TOOL_NAME,
    "prepare_post_review_comments_payload",
  );
  assertEquals(PENDING_REVIEW_STAGING_TOOL_NAME, REGISTERED_STAGING_TOOL_NAME);
});

Deno.test("omitted target resolves the PR from the completed review", () => {
  const text = buildPostReviewCommentsWorkflow();
  assertStringIncludes(text, "- Target: omitted");
  assertStringIncludes(
    text,
    "completed review earlier in this conversation",
  );
  assertStringIncludes(text, "if the PR cannot be identified unambiguously");
  // No PR identity may be invented when the target is omitted.
  assertFalse(text.includes("- Target: `https://"));
});

Deno.test("provided PR targets canonicalize to the base URL", () => {
  const text = buildPostReviewCommentsWorkflow({
    target: "https://github.com/example/project/pull/42/files?w=1#diff",
  });
  assertStringIncludes(
    text,
    "- Target: `https://github.com/example/project/pull/42`",
  );
  assertStringIncludes(text, "**example/project#42**");
  assertStringIncludes(
    text,
    "Work on exactly this pull request; never substitute another one",
  );
});

Deno.test("target validation accepts only public GitHub PR URLs", () => {
  assertEquals(validatePostReviewCommentsTarget(undefined), null);
  const pr = validatePostReviewCommentsTarget(
    "https://github.com/example/project/pull/7/commits",
  );
  assertFalse(pr === null);
  assertEquals(
    pr!.canonicalUrl,
    "https://github.com/example/project/pull/7",
  );

  for (
    const invalid of [
      "",
      "   ",
      "main",
      "origin/main",
      "fedcba9876543210fedcba9876543210fedcba98",
      "HEAD",
      "main..x",
      "main; rm -rf /",
      "$(touch)",
      "`id`",
      " leading-space",
      "trailing-space\n",
      "bad\0target",
      "https://gitlab.com/example/project/pull/7",
      "http://github.com/example/project/pull/7",
      "https://github.com/example/project/pull/7/hack",
      "https://github.com/example/project/pull/",
      "a".repeat(MAX_TARGET_LENGTH + 1),
    ]
  ) {
    assertThrows(
      () => validatePostReviewCommentsTarget(invalid),
      PostReviewCommentsInputError,
      "Invalid target",
      `expected rejection for ${JSON.stringify(invalid.slice(0, 40))}`,
    );
    assertThrows(
      () => buildPostReviewCommentsWorkflow({ target: invalid }),
      PostReviewCommentsInputError,
      "Invalid target",
    );
  }
});

Deno.test("workflow pins the payload to exactly the two PENDING-safe fields", () => {
  const text = buildPostReviewCommentsWorkflow();
  assertEquals([...PENDING_REVIEW_PAYLOAD_FIELDS], ["commit_id", "comments"]);
  for (const field of PENDING_REVIEW_PAYLOAD_FIELDS) {
    assertStringIncludes(text, `\`${field}\``);
  }
  assertStringIncludes(text, "no `event` field");
  assertStringIncludes(text, "a human writes the summary");
  // No JSON payload document appears in the workflow at all: staging and the
  // helper transport own the payload, so no event key or top-level body can
  // leak into agent-authored JSON.
  assertFalse(text.includes('"event"'), "no event key may ever appear");
  assertFalse(text.includes('{"commit_id"'), "no payload JSON may appear");
});

Deno.test("workflow stages through the MCP tool and runs the installed helper with the token only", () => {
  const text = buildPostReviewCommentsWorkflow();
  const stageIndex = text.indexOf("Step 7: Stage the comments");
  const helperIndex = text.indexOf("Step 8: Create the PENDING review");
  assertFalse(stageIndex === -1, "staging step missing");
  assertFalse(helperIndex === -1, "mutation step missing");
  assertEquals(stageIndex < helperIndex, true, "staging must precede mutation");

  assertStringIncludes(text, `\`${PENDING_REVIEW_STAGING_TOOL_NAME}\``);
  assertStringIncludes(text, PENDING_REVIEW_MUTATION_HELPER_INSTALL_PATH);
  assertStringIncludes(text, "--token <64-hex token from Step 7>");
  assertStringIncludes(text, "--origin <MCP server base URL>");
  assertStringIncludes(text, "single-use");
  assertStringIncludes(text, "JSON.stringify");
  assertStringIncludes(text, "--allow-run=gh");
  assertStringIncludes(text, "no scratch file is written");

  // The scratch-file transport is gone: the helper line carries no --input,
  // no file-writing tool, and no scratch input document.
  assertFalse(
    /pending_review_mutation\.ts.*--input/.test(text),
    "the helper invocation takes no --input",
  );
  assertFalse(
    text.includes("--input <input file>"),
    "no scratch input document",
  );
  assertFalse(
    text.includes("file-writing tool"),
    "no scratch file may be written",
  );
  assertFalse(
    text.includes("--allow-write"),
    "the helper needs no write permission",
  );
  assertFalse(
    text.includes("--allow-read"),
    "the helper needs no read permission",
  );
});

Deno.test("workflow requires explicit approval before staging and before mutation", () => {
  const text = buildPostReviewCommentsWorkflow();
  const approvalIndex = text.indexOf("Step 6: Approval gate");
  const stageIndex = text.indexOf("Step 7: Stage the comments");
  const mutateIndex = text.indexOf("Step 8: Create the PENDING review");
  assertFalse(approvalIndex === -1, "approval gate missing");
  assertEquals(
    approvalIndex < stageIndex,
    true,
    "approval must precede staging",
  );
  assertEquals(stageIndex < mutateIndex, true, "staging must precede mutation");
  assertStringIncludes(text, "The exact PR URL from Step 1");
  assertStringIncludes(text, "The recorded head SHA");
  assertStringIncludes(
    text,
    "The comment count and each comment's `path:line`",
  );
  assertStringIncludes(
    text,
    "Do not run Step 7 without an explicit yes",
  );
  assertStringIncludes(
    text,
    "No token may exist before this approval",
  );
});

Deno.test("workflow enforces the zero-comment rule before any staging", () => {
  const text = buildPostReviewCommentsWorkflow();
  const zeroIndex = text.indexOf("Step 4: Zero-comment rule");
  const stageIndex = text.indexOf("Step 7: Stage the comments");
  assertEquals(zeroIndex < stageIndex, true);
  assertStringIncludes(
    text,
    "do not call the staging tool, do not run the helper",
  );
  assertStringIncludes(text, "no pending review was created");
});

Deno.test("workflow states the unavoidable race interval instead of claiming closure", () => {
  const text = buildPostReviewCommentsWorkflow();
  assertStringIncludes(
    text,
    "an unavoidable interval during which the PR head can advance",
  );
  assertStringIncludes(
    text,
    "narrow this window; they cannot close it",
  );
  // No race-closure claims may remain anywhere.
  assertFalse(text.includes("closes the race"), "no race-closure claim");
  assertFalse(
    text.includes("This immediate re-read is what closes"),
    "no race-closure claim",
  );
  assertStringIncludes(
    text,
    "Exit code 3 reports the head or identity changed",
  );
  assertStringIncludes(text, "full stop with no retry");
  assertStringIncludes(
    text,
    "re-run the whole workflow from Step 1",
  );
  assertStringIncludes(text, "never retries");
  assertStringIncludes(text, "exactly once");
});

Deno.test("workflow reports post-create head drift without corrective action", () => {
  const text = buildPostReviewCommentsWorkflow();
  const mutateIndex = text.indexOf("Step 8: Create the PENDING review");
  const verifyIndex = text.indexOf("Step 9: Verify the created state");
  assertFalse(verifyIndex === -1, "post-creation state verification missing");
  assertEquals(mutateIndex < verifyIndex, true);
  assertStringIncludes(text, "It must be exactly `PENDING`");
  assertStringIncludes(
    text,
    "head advanced after the review was created",
  );
  assertStringIncludes(text, "Report that warning to the user verbatim");
  assertStringIncludes(text, "take no corrective action");
  assertStringIncludes(text, "perform no further mutation");
  assertStringIncludes(text, "no retry, no submit, no delete");
});

Deno.test("workflow prohibits the submit endpoint and every event value", () => {
  const text = buildPostReviewCommentsWorkflow();
  assertStringIncludes(
    text,
    FORBIDDEN_REVIEW_OPERATIONS[0],
  );
  assertEquals([...FORBIDDEN_REVIEW_EVENT_VALUES], [
    "COMMENT",
    "APPROVE",
    "REQUEST_CHANGES",
  ]);
  for (const event of FORBIDDEN_REVIEW_EVENT_VALUES) {
    assertStringIncludes(text, `\`${event}\``);
  }
  assertStringIncludes(text, "`gh pr review` in any form");
  assertStringIncludes(
    text,
    "PATCH, PUT, MERGE, or DELETE on any review, review-comment, thread, or pull-request endpoint",
  );
});

Deno.test("workflow verifies the PR and exact head before staging", () => {
  const text = buildPostReviewCommentsWorkflow();
  const verifyIndex = text.indexOf(
    "Step 1: Verify the PR and the exact head",
  );
  const stageIndex = text.indexOf("Step 7: Stage the comments");
  assertEquals(verifyIndex < stageIndex, true);
  assertStringIncludes(text, "Record the exact 40-hex `headRefOid`");
});

Deno.test("workflow bounds the duplicate lookup and stops without mutation when incomplete", () => {
  const text = buildPostReviewCommentsWorkflow();
  const dupIndex = text.indexOf("Step 5: Duplicate pending-review check");
  const mutateIndex = text.indexOf("Step 8: Create the PENDING review");
  assertEquals(dupIndex < mutateIndex, true);
  assertFalse(text.includes("--paginate"), "the lookup must not paginate");
  assertStringIncludes(
    text,
    `per_page=${DUPLICATE_REVIEW_LOOKUP_MAX_ENTRIES}`,
  );
  assertStringIncludes(
    text,
    `at most ${DUPLICATE_REVIEW_LOOKUP_MAX_ENTRIES} entries with no pagination`,
  );
  assertStringIncludes(text, "Never widen the lookup");
  assertStringIncludes(
    text,
    "GitHub's REST API cannot add comments to an existing pending review",
  );
  assertStringIncludes(text, "Never delete or submit the existing review");
});

Deno.test("workflow never mutates repository files or the workspace", () => {
  const text = buildPostReviewCommentsWorkflow();
  assertStringIncludes(text, "Never edit repository files");
  assertStringIncludes(
    text,
    "Never run checkout, stash, clone, reset, or rebase",
  );
  assertStringIncludes(text, "Never write scratch files");
  assertFalse(text.includes("<<"), "no heredoc may appear anywhere");
  assertFalse(text.includes("--argjson"), "payload must never be an argument");
  assertFalse(text.includes("--field"), "payload must never be an argument");
  assertFalse(/event\s*=/.test(text), "no event assignment may ever appear");
});

Deno.test("workflow helper reference matches the installer's fixed destination", async () => {
  const installer = await Deno.readTextFile(
    new URL("../install_review_mode.ts", import.meta.url),
  );
  assertStringIncludes(
    installer,
    ".local/bin/pending_review_mutation.ts",
    "the installer must own the fixed helper subpath",
  );
  const installerModule = await import("../install_review_mode.ts");
  assertEquals(
    PENDING_REVIEW_MUTATION_HELPER_INSTALL_PATH,
    `$HOME/${installerModule.HELPER_INSTALL_SUBPATH}`,
  );
  // The workflow text embeds the installed path and no repo-relative path.
  const text = buildPostReviewCommentsWorkflow();
  assertStringIncludes(text, PENDING_REVIEW_MUTATION_HELPER_INSTALL_PATH);
  assertFalse(
    text.includes("mcp-xai/post_pending_review_mutation.ts"),
    "the workflow must not reference the repo-relative helper",
  );
});

Deno.test("workflow references the checked-in helper source that exists on disk", async () => {
  const helper = await Deno.readTextFile(
    new URL("../post_pending_review_mutation.ts", import.meta.url),
  );
  assertStringIncludes(helper, "JSON.stringify");
  assertStringIncludes(helper, "new Deno.Command");
  assertStringIncludes(helper, '"PENDING"');
  assertStringIncludes(helper, "assertLiveHeadMatches");
  assertStringIncludes(helper, "--token");
  assertStringIncludes(helper, "--origin");
  assertFalse(helper.includes("<<"), "the helper must not use heredocs");
});

Deno.test("workflow classifies post-start helper failures as unknown and never claims no review was created for them", () => {
  const text = buildPostReviewCommentsWorkflow();
  assertFalse(
    text.includes(
      "Any other nonzero exit code means no review was created",
    ),
    "the false blanket classification must be gone",
  );
  assertFalse(text.includes("`5`"), "exit code 5 must be gone");
  assertStringIncludes(text, "Exit codes, classified honestly");
  assertStringIncludes(text, "`6`: UNKNOWN");
  assertStringIncludes(
    text,
    "The review may or may not exist. Never retry the mutation.",
  );
  assertStringIncludes(text, "cannot prove exact `PENDING` state");
  // Every unverified post-start shape routes through the same UNKNOWN exit:
  // malformed output, missing state, lowercase state, terminal state, nonzero
  // exit, timeout, and lost results.
  assertStringIncludes(
    text,
    "This covers gh exiting nonzero, a lost or timed-out result, a malformed response, and a missing or wrong `state`",
  );
  // Only failures strictly before the POST process may claim no creation.
  assertStringIncludes(
    text,
    "strictly before the review-creation POST process could start, so no review was created",
  );
  assertStringIncludes(
    text,
    "The POST process started, and the result could not be proven",
  );
});

Deno.test("workflow mandates read-only reconciliation before renewed approval or staging after an unknown outcome", () => {
  const text = buildPostReviewCommentsWorkflow();
  const mutateIndex = text.indexOf("Step 8: Create the PENDING review");
  const reconcileIndex = text.indexOf("### Exit 6 reconciliation");
  const verifyIndex = text.indexOf("## Step 9");
  assertFalse(reconcileIndex === -1, "reconciliation procedure missing");
  assertEquals(
    mutateIndex < reconcileIndex,
    true,
    "reconciliation must follow the mutation",
  );
  assertEquals(
    reconcileIndex < verifyIndex,
    true,
    "reconciliation must precede Step 9",
  );
  assertStringIncludes(
    text,
    "(read-only, before any renewed approval or staging)",
  );
  assertStringIncludes(
    text,
    "Exit 6 covers every unverified post-start outcome",
  );
  assertStringIncludes(text, "before any renewed approval or staging");
  // A missing or different state is the same UNKNOWN outcome with the same
  // reconciliation, never a distinct safety-failure classification.
  assertStringIncludes(
    text,
    "the helper exits 6 with the UNKNOWN reconciliation instruction",
  );
  assertFalse(
    text.includes("safety failure"),
    "the distinct safety-failure classification must be gone",
  );
  // The lookup is bounded and read-only: same bound as Step 5, no pagination,
  // and no mutation verb anywhere in the reconciliation section.
  const reconcileSection = text.slice(reconcileIndex, verifyIndex);
  assertStringIncludes(
    reconcileSection,
    `per_page=${DUPLICATE_REVIEW_LOOKUP_MAX_ENTRIES}`,
  );
  assertFalse(reconcileSection.includes("--paginate"));
  assertFalse(reconcileSection.includes("--method POST"));
  assertStringIncludes(reconcileSection, "Never widen the lookup.");
  // Decision rule: a matching pending review wins and no correction runs.
  assertStringIncludes(
    text,
    "Do not delete it. Do not submit it. Do not create another review.",
  );
  assertStringIncludes(text, "The user decides in the GitHub UI.");
  assertStringIncludes(
    text,
    "Renewed explicit user approval is required before staging again",
  );
  assertStringIncludes(
    text,
    "report that reconciliation is incomplete and stop without mutation",
  );
});

Deno.test("workflow documents token exposure accurately with no secrecy claim", () => {
  const text = buildPostReviewCommentsWorkflow();
  assertFalse(
    text.includes("keep it out of logs"),
    "the inaccurate secrecy claim must be gone",
  );
  assertFalse(text.includes("out of logs and notes"));
  assertStringIncludes(text, "model-visible");
  assertStringIncludes(
    text,
    "transcripts, process listings, command logs, or shell history",
  );
  assertStringIncludes(text, "carries no GitHub authority");
  assertStringIncludes(
    text,
    "command-execution mechanism instead of an interactive shell",
  );
  assertStringIncludes(
    text,
    "That reduces exposure without removing it",
  );
  assertStringIncludes(
    text,
    "one-time read and consumption of the staged payload",
  );
});
