import {
  assertEquals,
  assertFalse,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  COMMAND_ARG_KEYS,
  CommandArgsError,
  parseParallelCodeReviewCommandArgs,
} from "./command_args.ts";
import {
  buildZooParallelCodeReviewWorkflow,
  ParallelCodeReviewInputError,
} from "./prompts/parallel_code_review.ts";

const commandUrl = new URL(
  "./commands/parallel-code-review.md",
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
    () => parseParallelCodeReviewCommandArgs(input),
    CommandArgsError,
    message,
  );
}

Deno.test("canonical command uses only recognized frontmatter", async () => {
  const command = parseCommand(await Deno.readTextFile(commandUrl));
  assertEquals(Object.keys(command.metadata).sort(), [
    "argument-hint",
    "description",
    "mode",
  ]);
  assertEquals(
    command.metadata["argument-hint"],
    'target=<base-ref-or-github-pr-url> [goal="..."] [focus="reviewer,..."]',
  );
  assertEquals(command.metadata.mode, "code");
  assertStringIncludes(command.metadata.description, "review workflow");
});

Deno.test("canonical command defines the grammar before any MCP call", async () => {
  const { body } = parseCommand(await Deno.readTextFile(commandUrl));
  // Whitespace-flattened view keeps phrase assertions robust against
  // markdown reflow (deno fmt wraps long lines).
  const flat = body.replace(/\s+/g, " ");
  const grammarIndex = flat.indexOf(
    "Parse the trailing text with this grammar",
  );
  const stopIndex = flat.indexOf("stop before any MCP call");
  const callIndex = flat.indexOf("`get_parallel_code_review_workflow`");
  const approvalsIndex = flat.indexOf("Never auto-approve");
  assertFalse(grammarIndex === -1, "grammar section missing");
  assertFalse(stopIndex === -1, "grammar-error stop rule missing");
  assertFalse(callIndex === -1, "MCP tool call missing");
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
  assertEquals(callIndex < approvalsIndex, true, "approvals close the command");

  for (const key of COMMAND_ARG_KEYS) {
    assertStringIncludes(flat, `\`${key}\``);
  }
  assertStringIncludes(flat, "`origin/main`");
  assertStringIncludes(flat, "unquoted token");
  assertStringIncludes(flat, "JSON-style double-quoted string");
  // Prose and parser agree: one-or-more ASCII spaces, optional leading or
  // trailing spaces — and the grammar is not claimed to be "exact".
  assertStringIncludes(flat, "one or more ASCII spaces");
  assertStringIncludes(flat, "optional leading or trailing ASCII spaces");
  assertFalse(/this exact grammar/.test(flat));
  // A provided goal must contain a non-whitespace character.
  assertStringIncludes(flat, "at least one non-whitespace character");
  assertStringIncludes(flat, "whitespace-only goals");
  assertStringIncludes(flat, "unkeyed input");
  assertStringIncludes(flat, "unterminated quotes");
  assertStringIncludes(flat, "invalid escapes");
  assertStringIncludes(flat, "control characters");
  assertFalse(body.includes("## Reviewer persona catalog"));
});

Deno.test("canonical command is a thin fail-closed MCP adapter without transport details", async () => {
  const { body } = parseCommand(await Deno.readTextFile(commandUrl));
  const flat = body.replace(/\s+/g, " ");
  assertStringIncludes(flat, "`get_parallel_code_review_workflow`");
  assertStringIncludes(flat, "tool or server is unavailable");
  assertStringIncludes(flat, "stop with a prerequisite error");
  assertStringIncludes(flat, "do not embed or improvise a stale workflow");
  // The transport endpoint is configured in .mcp.json, never in the command.
  assertFalse(/localhost|127\.0\.0\.1|:1337|\bmcp-xai\b/.test(body));
  assertFalse(/https?:\/\/(?!github\.com)/.test(body));
  assertFalse(/(?:token|password|api[_ -]?key)\s*[:=]/i.test(body));
  assertEquals(body.length < 1_500, true);
});

Deno.test("reference grammar parser accepts documented valid inputs", () => {
  assertEquals(parseParallelCodeReviewCommandArgs(""), {});
  assertEquals(
    parseParallelCodeReviewCommandArgs("target=origin/main"),
    { target: "origin/main" },
  );
  assertEquals(
    parseParallelCodeReviewCommandArgs(
      'target=main goal="verify login" focus=security-privacy',
    ),
    { target: "main", goal: "verify login", focus: "security-privacy" },
  );
  assertEquals(
    parseParallelCodeReviewCommandArgs(
      'target=https://github.com/owner/repo/pull/123 goal="fix \\"x\\""',
    ),
    { target: "https://github.com/owner/repo/pull/123", goal: 'fix "x"' },
  );
  assertEquals(
    parseParallelCodeReviewCommandArgs('goal="line\\nbreak"'),
    { goal: "line\nbreak" },
  );
  assertEquals(
    parseParallelCodeReviewCommandArgs(
      "focus=security-privacy,correctness-contract",
    ),
    { focus: "security-privacy,correctness-contract" },
  );
});

Deno.test("reference grammar parser accepts multi-space and leading/trailing compatibility", () => {
  assertEquals(
    parseParallelCodeReviewCommandArgs(
      '  target=main   goal="verify login"  focus=security-privacy  ',
    ),
    {
      target: "main",
      goal: "verify login",
      focus: "security-privacy",
    },
  );
});

Deno.test("reference grammar parser rejects malformed and injection-shaped input", () => {
  expectGrammarError("review the auth code", "Unkeyed input");
  expectGrammarError("target=main rm -rf /", "Unkeyed input");
  expectGrammarError("=value", "Invalid key");
  expectGrammarError("badkey=1", "Unknown key");
  expectGrammarError("target=a target=b", "Duplicate key");
  expectGrammarError("target=", "Empty value");
  expectGrammarError('target=""', "Empty value");
  expectGrammarError("focus=", "Empty value");
  expectGrammarError('goal="unterminated', "Unterminated quoted value");
  expectGrammarError('goal="bad\\qescape"', "Invalid escape");
  expectGrammarError('goal="bad\\uZZZZ"', "Invalid \\u escape");
  expectGrammarError('goal="a"b', "Unexpected text after quoted value");
  expectGrammarError('target="a\nb"', "Raw control character");
  expectGrammarError(
    "target=main\textra",
    "Invalid character in unquoted value",
  );
  expectGrammarError('target=ma"in', "must not contain quotes");
  expectGrammarError("target=ünïcode", "Invalid character in unquoted value");
  // A provided goal must contain a non-whitespace character after decoding.
  expectGrammarError('goal="   "', 'Whitespace-only value for key "goal"');
  expectGrammarError('goal="\\u00a0"', "Whitespace-only value");
});

Deno.test("grammar values pass through builder validation as defense in depth", () => {
  for (
    const input of [
      "target=main;rm",
      "target=$(touch)",
      "target=`id`",
      "target=main..x",
      "target=HEAD",
    ]
  ) {
    const parsed = parseParallelCodeReviewCommandArgs(input);
    assertThrows(
      () => buildZooParallelCodeReviewWorkflow(parsed),
      ParallelCodeReviewInputError,
      "Invalid target",
    );
  }
  const parsed = parseParallelCodeReviewCommandArgs("target=main");
  assertEquals(
    buildZooParallelCodeReviewWorkflow(parsed),
    buildZooParallelCodeReviewWorkflow({ target: "main" }),
  );
});
