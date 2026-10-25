/**
 * Reference parser for the trailing-text grammars documented in the
 * repository-canonical command sources installed user-globally:
 * `commands/parallel-code-review.md` (keys `target`, `goal`, `focus`),
 * `commands/zoo-code-review.md` (keys `target`, `goal` only), and
 * `commands/post-review-comments.md` (key `target` only; empty input is
 * valid and means the pull request is resolved from the completed review).
 *
 * Grammar: `key=value` pairs separated by one or more ASCII spaces, with
 * optional leading/trailing ASCII spaces (matching this parser's long-standing
 * compatibility). Keys are case-sensitive lowercase names from the
 * caller-supplied allow-list (no duplicates, no empty or unknown keys, every
 * token must be keyed). Values are either an unquoted token (printable ASCII,
 * no spaces, no quotes) or a JSON-style double-quoted string supporting
 * exactly the JSON escapes (`\"`, `\\`, `\/`, `\b`, `\f`, `\n`, `\r`, `\t`,
 * `\uXXXX`); raw control characters are rejected everywhere, quoted values may
 * not be followed by stray text, and unterminated quotes are errors. All
 * values must be non-empty, and a provided `goal` must contain at least one
 * non-whitespace character after JSON decoding; `target` defaults to
 * `origin/main` when omitted. Empty input yields all defaults.
 *
 * This parser exists so the model-mediated command grammars stay decidable and
 * testable: `parallel_code_review_command_test.ts` and
 * `zoo_code_review_command_test.ts` prove they reject malformed and
 * injection-shaped input deterministically, and the MCP workflow tools
 * re-validate every value independently as defense in depth.
 */
export const COMMAND_ARG_KEYS = ["target", "goal", "focus"] as const;

/** The lightweight `/zoo-code-review` grammar accepts no `focus` key. */
export const ZOO_CODE_REVIEW_COMMAND_ARG_KEYS = ["target", "goal"] as const;

/**
 * The `/post-review-comments` grammar accepts only `target` (a GitHub PR URL);
 * empty input is valid and resolves the PR from the prior review.
 */
export const POST_REVIEW_COMMENTS_COMMAND_ARG_KEYS = ["target"] as const;

export type CommandArgKey = (typeof COMMAND_ARG_KEYS)[number];

export interface ParsedCommandArgs {
  target?: string;
  goal?: string;
  focus?: string;
}

export class CommandArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommandArgsError";
  }
}

const KEY_RE = /^[a-z][a-z-]*$/;
const UNICODE_ESCAPE_RE = /^[0-9a-fA-F]{4}$/;
const SIMPLE_ESCAPES: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  "b": "\b",
  "f": "\f",
  "n": "\n",
  "r": "\r",
  "t": "\t",
};

export function parseCommandArgs(
  input: string,
  allowedKeys: readonly string[],
): ParsedCommandArgs {
  const args: ParsedCommandArgs = {};
  const seen = new Set<string>();
  let i = 0;
  const n = input.length;

  const skipSpaces = () => {
    while (i < n && input[i] === " ") i++;
  };
  const isControl = (ch: string) => ch < "\u0020" || ch === "\u007f";

  skipSpaces();
  while (i < n) {
    const eq = input.indexOf("=", i);
    if (eq < 0) {
      throw new CommandArgsError(
        "Unkeyed input: every argument must be KEY=value.",
      );
    }
    const key = input.slice(i, eq);
    if (!KEY_RE.test(key)) {
      throw new CommandArgsError(`Invalid key: "${key}".`);
    }
    if (!allowedKeys.includes(key)) {
      throw new CommandArgsError(
        `Unknown key: "${key}". Supported keys: ${allowedKeys.join(", ")}.`,
      );
    }
    if (seen.has(key)) {
      throw new CommandArgsError(`Duplicate key: "${key}".`);
    }
    seen.add(key);
    i = eq + 1;

    if (i < n && input[i] === '"') {
      i++;
      let value = "";
      let closed = false;
      while (i < n) {
        const ch = input[i];
        if (ch === '"') {
          closed = true;
          i++;
          break;
        }
        if (ch === "\\") {
          const escape = input[i + 1];
          if (escape === "u") {
            const hex = input.slice(i + 2, i + 6);
            if (!UNICODE_ESCAPE_RE.test(hex)) {
              throw new CommandArgsError(
                `Invalid \\u escape in quoted value for key "${key}".`,
              );
            }
            value += String.fromCharCode(parseInt(hex, 16));
            i += 6;
            continue;
          }
          const mapped = SIMPLE_ESCAPES[escape];
          if (mapped === undefined) {
            throw new CommandArgsError(
              `Invalid escape in quoted value for key "${key}".`,
            );
          }
          value += mapped;
          i += 2;
          continue;
        }
        if (isControl(ch)) {
          throw new CommandArgsError(
            `Raw control character in quoted value for key "${key}".`,
          );
        }
        value += ch;
        i++;
      }
      if (!closed) {
        throw new CommandArgsError(
          `Unterminated quoted value for key "${key}".`,
        );
      }
      if (i < n && input[i] !== " ") {
        throw new CommandArgsError(
          `Unexpected text after quoted value for key "${key}".`,
        );
      }
      assign(args, key, value);
    } else {
      let value = "";
      while (i < n && input[i] !== " ") {
        const ch = input[i];
        if (ch === '"') {
          throw new CommandArgsError(
            `Unquoted value for key "${key}" must not contain quotes; use a quoted value.`,
          );
        }
        if (ch < "\u0021" || ch > "\u007e") {
          throw new CommandArgsError(
            `Invalid character in unquoted value for key "${key}"; use a quoted value.`,
          );
        }
        value += ch;
        i++;
      }
      assign(args, key, value);
    }
    skipSpaces();
  }
  return args;
}

/** `/parallel-code-review` grammar: keys `target`, `goal`, `focus`. */
export function parseParallelCodeReviewCommandArgs(
  input: string,
): ParsedCommandArgs {
  return parseCommandArgs(input, COMMAND_ARG_KEYS);
}

/** `/zoo-code-review` grammar: keys `target`, `goal` only (no `focus`). */
export function parseZooCodeReviewCommandArgs(
  input: string,
): ParsedCommandArgs {
  return parseCommandArgs(input, ZOO_CODE_REVIEW_COMMAND_ARG_KEYS);
}

/**
 * `/post-review-comments` grammar: key `target` only (a GitHub PR URL).
 * Empty input is valid: the omitted target is resolved from the prior review.
 */
export function parsePostReviewCommentsCommandArgs(
  input: string,
): ParsedCommandArgs {
  return parseCommandArgs(input, POST_REVIEW_COMMENTS_COMMAND_ARG_KEYS);
}

function assign(args: ParsedCommandArgs, key: string, value: string): void {
  if (value.length === 0) {
    throw new CommandArgsError(`Empty value for key "${key}".`);
  }
  // Shared invariant for both review commands: a provided goal must contain
  // at least one non-whitespace character after JSON decoding (the MCP tools
  // and workflow builders enforce the same invariant independently).
  if (key === "goal" && value.trim().length === 0) {
    throw new CommandArgsError(
      `Whitespace-only value for key "${key}"; a provided goal must contain at least one non-whitespace character.`,
    );
  }
  args[key as CommandArgKey] = value;
}
