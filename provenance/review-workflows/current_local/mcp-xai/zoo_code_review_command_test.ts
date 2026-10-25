import {
  assertEquals,
  assertFalse,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  CommandArgsError,
  parseZooCodeReviewCommandArgs,
  ZOO_CODE_REVIEW_COMMAND_ARG_KEYS,
} from "./command_args.ts";
import {
  buildZooCodeReviewWorkflow,
  ZooCodeReviewInputError,
} from "./prompts/zoo_code_review.ts";
import { ZOO_CODE_REVIEW_TOOL_NAME } from "./zoo_code_review_tool.ts";

const commandUrl = new URL("./commands/zoo-code-review.md", import.meta.url);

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
    () => parseZooCodeReviewCommandArgs(input),
    CommandArgsError,
    message,
  );
}

Deno.test("canonical lightweight command uses only recognized frontmatter", async () => {
  const command = parseCommand(await Deno.readTextFile(commandUrl));
  assertEquals(Object.keys(command.metadata).sort(), [
    "argument-hint",
    "description",
    "mode",
  ]);
  assertEquals(
    command.metadata["argument-hint"],
    '[target=<base-ref-or-github-pr-url>] [goal="..."]',
  );
  assertEquals(command.metadata.mode, "review");
  assertStringIncludes(command.metadata.description, "lightweight");
  assertStringIncludes(command.metadata.description, "review workflow");
});

Deno.test("canonical lightweight command defines the grammar before any MCP call", async () => {
  const { body } = parseCommand(await Deno.readTextFile(commandUrl));
  const flat = body.replace(/\s+/g, " ");
  const grammarIndex = flat.indexOf(
    "Parse the trailing text with this grammar",
  );
  const stopIndex = flat.indexOf("stop before any MCP call");
  const callIndex = flat.indexOf("`get_zoo_code_review_workflow`");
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

  // Keys are exactly `target` and `goal`; no persona focus is offered.
  assertEquals([...ZOO_CODE_REVIEW_COMMAND_ARG_KEYS], ["target", "goal"]);
  assertStringIncludes(flat, "`target`, `goal` only");
  assertStringIncludes(flat, "any `focus` key");
  assertStringIncludes(flat, "`origin/main`");
  assertStringIncludes(flat, "unquoted token");
  assertStringIncludes(flat, "JSON-style double-quoted string");
  // Prose and parser agree: one-or-more ASCII spaces, optional leading or
  // trailing spaces — and the grammar is not claimed to be "exact".
  assertStringIncludes(flat, "one or more ASCII spaces");
  assertStringIncludes(
    flat,
    "optional leading or trailing ASCII spaces",
  );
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

Deno.test("canonical lightweight command is a thin fail-closed CI-complementary adapter without transport details", async () => {
  const { body } = parseCommand(await Deno.readTextFile(commandUrl));
  const flat = body.replace(/\s+/g, " ");
  // The exact MCP tool name must match the registered tool.
  assertStringIncludes(flat, `\`${ZOO_CODE_REVIEW_TOOL_NAME}\``);
  // CI-complementary purpose is stated in the command itself.
  assertStringIncludes(flat, "complements CI");
  assertStringIncludes(flat, "never replays CI-owned checks");
  assertStringIncludes(flat, "never delegates to subagents");
  assertStringIncludes(flat, "tool or server is unavailable");
  assertStringIncludes(flat, "stop with a prerequisite error");
  assertStringIncludes(flat, "do not embed or improvise a stale workflow");
  // The transport endpoint is configured in .mcp.json, never in the command.
  assertFalse(/localhost|127\.0\.0\.1|:1337|\bmcp-xai\b/.test(body));
  assertFalse(/https?:\/\/(?!github\.com)/.test(body));
  assertFalse(/(?:token|password|api[_ -]?key)\s*[:=]/i.test(body));
  // The adapter states its CI-synthesis and introspection contract, but must
  // stay thin: the workflow it fetches is authoritative and far larger.
  assertEquals(body.length < 1_800, true);
});

Deno.test("lightweight grammar parser accepts documented valid inputs", () => {
  assertEquals(parseZooCodeReviewCommandArgs(""), {});
  assertEquals(
    parseZooCodeReviewCommandArgs("target=origin/main"),
    { target: "origin/main" },
  );
  assertEquals(
    parseZooCodeReviewCommandArgs('target=main goal="verify login"'),
    { target: "main", goal: "verify login" },
  );
  // Documented compatibility: one-or-more separators and optional
  // leading/trailing ASCII spaces are accepted.
  assertEquals(
    parseZooCodeReviewCommandArgs('  target=main   goal="verify login"  '),
    { target: "main", goal: "verify login" },
  );
  assertEquals(
    parseZooCodeReviewCommandArgs(
      'target=https://github.com/owner/repo/pull/123 goal="fix \\"x\\""',
    ),
    { target: "https://github.com/owner/repo/pull/123", goal: 'fix "x"' },
  );
  assertEquals(
    parseZooCodeReviewCommandArgs('goal="line\\nbreak"'),
    { goal: "line\nbreak" },
  );
});

Deno.test("lightweight grammar parser rejects malformed, unkeyed, unknown, and injection-shaped input", () => {
  expectGrammarError("review the auth code", "Unkeyed input");
  expectGrammarError("target=main rm -rf /", "Unkeyed input");
  expectGrammarError("=value", "Invalid key");
  expectGrammarError("badkey=1", "Unknown key");
  // `focus` is not part of the lightweight grammar.
  expectGrammarError("focus=security-privacy", "Unknown key");
  expectGrammarError("target=a target=b", "Duplicate key");
  expectGrammarError("target=", "Empty value");
  expectGrammarError('target=""', "Empty value");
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
  expectGrammarError('goal="\\t\\n"', "Whitespace-only value");
  expectGrammarError('goal="\\u00a0"', "Whitespace-only value");
  expectGrammarError('goal="\\u2028"', "Whitespace-only value");
  // Same rejection for the unquoted empty-adjacent form.
  expectGrammarError("goal=", "Empty value");
});

Deno.test("lightweight grammar values pass through builder validation as defense in depth", () => {
  for (
    const input of [
      "target=main;rm",
      "target=$(touch)",
      "target=`id`",
      "target=main..x",
      "target=HEAD",
    ]
  ) {
    const parsed = parseZooCodeReviewCommandArgs(input);
    assertThrows(
      () => buildZooCodeReviewWorkflow(parsed),
      ZooCodeReviewInputError,
      "Invalid target",
    );
  }
  const parsed = parseZooCodeReviewCommandArgs("target=main");
  assertEquals(
    buildZooCodeReviewWorkflow(parsed),
    buildZooCodeReviewWorkflow({ target: "main" }),
  );
});
