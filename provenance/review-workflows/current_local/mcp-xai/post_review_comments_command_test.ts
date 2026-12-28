import {
  assertEquals,
  assertFalse,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  CommandArgsError,
  parsePostReviewCommentsCommandArgs,
  POST_REVIEW_COMMENTS_COMMAND_ARG_KEYS,
} from "./command_args.ts";
import {
  buildPostReviewCommentsWorkflow,
  PostReviewCommentsInputError,
} from "./prompts/post_review_comments.ts";
import { POST_REVIEW_COMMENTS_TOOL_NAME } from "./post_review_comments_tool.ts";

const commandUrl = new URL(
  "./commands/post-review-comments.md",
  import.meta.url,
);

function parseCommand(markdown: string): {
  metadata: Record<string, string>;
  body: string;
} {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new Error("Command has no valid frontmatter block");
  const metadata: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const separator = line.indexOf(":");
    if (separator < 1) throw new Error(`Malformed frontmatter line: ${line}`);
    const key = line.slice(0, separator);
    if (key in metadata) throw new Error(`Duplicate frontmatter key: ${key}`);
    metadata[key] = line.slice(separator + 1).trim();
  }
  return { metadata, body: match[2] };
}

function expectGrammarError(input: string, message: string): void {
  assertThrows(
    () => parsePostReviewCommentsCommandArgs(input),
    CommandArgsError,
    message,
  );
}

Deno.test("canonical pending-review command uses only recognized frontmatter", async () => {
  const command = parseCommand(await Deno.readTextFile(commandUrl));
  assertEquals(Object.keys(command.metadata).sort(), [
    "argument-hint",
    "description",
    "mode",
  ]);
  assertEquals(
    command.metadata["argument-hint"],
    "[target=<github-pr-url>]",
  );
  // The global custom review mode has sufficient command and MCP access and
  // no edit access, matching the no-repository-writes contract.
  assertEquals(command.metadata.mode, "review");
  assertStringIncludes(command.metadata.description, "PENDING");
  assertStringIncludes(command.metadata.description, "never submitted");
});

Deno.test("canonical pending-review command defines the grammar before any MCP call", async () => {
  const { body } = parseCommand(await Deno.readTextFile(commandUrl));
  const flat = body.replace(/\s+/g, " ");
  const grammarIndex = flat.indexOf(
    "Parse the trailing text with this grammar",
  );
  const stopIndex = flat.indexOf("stop before any MCP call");
  const callIndex = flat.indexOf(`\`${POST_REVIEW_COMMENTS_TOOL_NAME}\``);
  const pendingIndex = flat.indexOf("PENDING-only");
  const noEditIndex = flat.indexOf("never edit repository files");
  const approvalsIndex = flat.indexOf("Never auto-approve");
  assertFalse(grammarIndex === -1, "grammar section missing");
  assertFalse(stopIndex === -1, "grammar-error stop rule missing");
  assertFalse(callIndex === -1, "MCP tool call missing");
  assertFalse(pendingIndex === -1, "PENDING-only contract missing");
  assertFalse(noEditIndex === -1, "no-repository-edits rule missing");
  assertFalse(approvalsIndex === -1, "approval preservation missing");
  assertEquals(
    grammarIndex < callIndex,
    true,
    "grammar must precede the MCP call",
  );
  assertEquals(
    stopIndex < callIndex,
    true,
    "stop-on-grammar-error must precede the MCP call",
  );
  assertEquals(
    pendingIndex < approvalsIndex,
    true,
    "PENDING-only contract must precede the closing approvals",
  );
  assertEquals(callIndex < approvalsIndex, true, "approvals close the command");

  // The key list is exactly `target`; findings are never command arguments.
  assertEquals([...POST_REVIEW_COMMENTS_COMMAND_ARG_KEYS], ["target"]);
  assertStringIncludes(flat, "Key: `target` only");
  assertStringIncludes(flat, "Findings are never command arguments");
  assertStringIncludes(flat, "Empty input is valid");
  assertStringIncludes(flat, "completed review earlier in this conversation");
  assertStringIncludes(flat, '`goal="..."`');
  assertStringIncludes(
    flat,
    "never submits, approves, requests changes, dismisses, or publishes",
  );
  assertStringIncludes(
    flat,
    "The `review` mode supplies the command and MCP access",
  );
  assertStringIncludes(flat, "grants no file-edit access");
  assertStringIncludes(flat, "stop with a prerequisite error");
  assertStringIncludes(flat, "do not improvise the workflow");
});

Deno.test("canonical pending-review command is a thin fail-closed adapter without transport details", async () => {
  const { body } = parseCommand(await Deno.readTextFile(commandUrl));
  const flat = body.replace(/\s+/g, " ");
  // The exact MCP tool name must match the registered tool.
  assertStringIncludes(flat, `\`${POST_REVIEW_COMMENTS_TOOL_NAME}\``);
  // The transport endpoint is configured in .mcp.json, never in the command.
  assertFalse(/localhost|127\.0\.0\.1|:1337|\bmcp-xai\b/.test(body));
  assertFalse(/https?:\/\/(?!github\.com)/.test(body));
  assertFalse(/(?:token|password|api[_ -]?key)\s*[:=]/i.test(body));
  assertEquals(body.length < 1_500, true);
});

Deno.test("pending-review grammar parser accepts documented valid inputs", () => {
  assertEquals(parsePostReviewCommentsCommandArgs(""), {});
  assertEquals(
    parsePostReviewCommentsCommandArgs(
      "target=https://github.com/owner/repo/pull/123",
    ),
    { target: "https://github.com/owner/repo/pull/123" },
  );
  assertEquals(
    parsePostReviewCommentsCommandArgs(
      '  target="https://github.com/owner/repo/pull/123/files"  ',
    ),
    { target: "https://github.com/owner/repo/pull/123/files" },
  );
});

Deno.test("pending-review grammar parser rejects malformed, unkeyed, unknown, and findings-shaped input", () => {
  expectGrammarError("post these comments", "Unkeyed input");
  expectGrammarError("target=main rm -rf /", "Unkeyed input");
  expectGrammarError("=value", "Invalid key");
  expectGrammarError("goal=verify", "Unknown key");
  expectGrammarError("focus=security-privacy", "Unknown key");
  expectGrammarError("findings=blocking", "Unknown key");
  expectGrammarError("target=a target=b", "Duplicate key");
  expectGrammarError("target=", "Empty value");
  expectGrammarError('target=""', "Empty value");
  expectGrammarError('target="unterminated', "Unterminated quoted value");
  expectGrammarError("target=ünïcode", "Invalid character in unquoted value");
});

Deno.test("pending-review grammar values pass through builder validation as defense in depth", () => {
  for (
    const input of [
      "target=main",
      "target=main;rm",
      "target=$(touch)",
      "target=`id`",
      "target=fedcba9876543210fedcba9876543210fedcba98",
    ]
  ) {
    const parsed = parsePostReviewCommentsCommandArgs(input);
    assertThrows(
      () => buildPostReviewCommentsWorkflow(parsed),
      PostReviewCommentsInputError,
      "Invalid target",
    );
  }
  const parsed = parsePostReviewCommentsCommandArgs(
    "target=https://github.com/owner/repo/pull/5",
  );
  assertEquals(
    buildPostReviewCommentsWorkflow(parsed),
    buildPostReviewCommentsWorkflow({
      target: "https://github.com/owner/repo/pull/5",
    }),
  );
});
