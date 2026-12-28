/**
 * Checked-in mutation helper for the PENDING-only inline-review workflow
 * returned by the read-only `get_post_review_comments_workflow` tool.
 *
 * The helper is self-contained: the installer copies this file verbatim to a
 * stable global path, so it must not import sibling modules.
 *
 * Exposure note (stated accurately, no secrecy claim): the `--token` value
 * is model-visible, travels in this helper's command line, and can reach
 * conversation transcripts, process listings, command logs, or shell
 * history. It grants one-time read and consumption of the staged payload
 * and carries no GitHub authority. It stays single-use with a short TTL.
 *
 * Safety contract:
 * - Structured review data never travels through shell syntax, arguments, or
 *   scratch files. The helper accepts only `--token` (64-hex, from the
 *   `prepare_post_review_comments_payload` staging tool) and `--origin` (the
 *   strictly validated base URL of the MCP server). It retrieves the staged
 *   document with exactly one POST to the server's pending-review payload
 *   endpoint, validates the document again, and never retries retrieval.
 * - The API payload is produced only by JSON.stringify, so quotes,
 *   backslashes, newlines, control characters, shell syntax, and
 *   delimiter-like text stay byte-exact inside JSON strings.
 * - `gh` is spawned through a fixed argument vector with no shell; comment
 *   text never appears in any argument.
 * - Before the POST the helper re-reads the live PR with `gh pr view` and
 *   requires the exact owner/repo/PR/head identity: the returned URL must
 *   equal the staged identity and `headRefOid` must equal the recorded
 *   `commit_id`. The read narrows the race window; it cannot close it.
 * - The POST omits `event` and carries exactly `commit_id` and `comments`.
 *   The helper distinguishes outcomes honestly: a failure before the POST
 *   process starts proves no mutation, and every result after the POST
 *   process started that cannot prove exact `PENDING` state (a malformed
 *   response, a missing or wrong state, a nonzero gh exit, a timeout, or a
 *   lost result) is UNKNOWN. None of these outcomes is ever retried.
 * - After a PENDING review is created the helper performs head-drift
 *   detection only: one more read-only head read, and a warning when the
 *   head advanced. It never retries, submits, deletes, or corrects.
 *
 * Exit codes: 0 success (state proven PENDING), 1 input or retrieval error
 * (no mutation), 2 usage error, 3 identity or head changed since
 * verification (no mutation), 4 gh failed strictly before the
 * review-creation POST process started (no mutation), 6 UNKNOWN: the POST
 * process started but its result cannot prove exact PENDING state (malformed
 * response, missing or wrong state, nonzero gh exit, timeout, or lost
 * result), so the review may or may not exist. Exit 6 mandates read-only
 * reconciliation before any renewed approval or staging.
 *
 * Usage:
 *   deno run --allow-net --allow-run=gh post_pending_review_mutation.ts \
 *     --token <64-hex token> --origin <MCP server origin>
 */

export const MAX_COMMENTS = 50;
export const MAX_COMMENT_BODY_CHARS = 65_536;
export const MAX_COMMENT_PATH_CHARS = 512;
const MAX_PAYLOAD_CHARS = 256_000;
export const MAX_LINE = 1_000_000;
const GH_TIMEOUT_MS = 120_000;
const RETRIEVAL_TIMEOUT_MS = 30_000;

const OWNER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;

/** Mirrors PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH in the payload store. */
export const PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH =
  "/internal/pending-review-payload";

/** Mirrors PENDING_REVIEW_PAYLOAD_TOKEN_PATTERN in the payload store. */
export const PENDING_REVIEW_PAYLOAD_TOKEN_PATTERN = /^[0-9a-f]{64}$/;

const INPUT_REQUIRED_KEYS = ["owner", "repo", "pr", "commit_id", "comments"];
const COMMENT_REQUIRED_KEYS = ["path", "line", "side", "body"];
const COMMENT_OPTIONAL_KEYS = ["start_line"];

export class PendingReviewMutationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PendingReviewMutationError";
  }
}

export interface PendingReviewCommentInput {
  path: string;
  line: number;
  side: "RIGHT";
  body: string;
  start_line?: number;
}

export interface PendingReviewInput {
  owner: string;
  repo: string;
  pr: number;
  commit_id: string;
  comments: PendingReviewCommentInput[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function invalid(message: string): PendingReviewMutationError {
  return new PendingReviewMutationError(`invalid input: ${message}`);
}

function errorMessage(error: unknown): string {
  return error instanceof PendingReviewMutationError
    ? error.message
    : String(error);
}

function expectObject(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainObject(value)) throw invalid(`${label} must be an object`);
  return value;
}

function expectExactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): void {
  const actual = Object.keys(value);
  const missing = required.filter((key) => !actual.includes(key));
  if (missing.length > 0) {
    throw invalid(`${label} is missing field(s): ${missing.join(", ")}`);
  }
  const unexpected = actual.filter(
    (key) => !required.includes(key) && !optional.includes(key),
  );
  if (unexpected.length > 0) {
    throw invalid(
      `${label} has unexpected field(s): ${unexpected.join(", ")}`,
    );
  }
}

function expectInteger(
  value: unknown,
  label: string,
  min: number,
  max: number,
): number {
  if (
    typeof value !== "number" || !Number.isInteger(value) ||
    value < min || value > max
  ) {
    throw invalid(`${label} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function expectPattern(value: unknown, label: string, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw invalid(`${label} must match ${pattern}`);
  }
  return value;
}

function validateCommentPath(value: unknown): string {
  if (
    typeof value !== "string" || value.length === 0 ||
    value.length > MAX_COMMENT_PATH_CHARS
  ) {
    throw invalid(
      `comment path must be a non-empty string of at most ${MAX_COMMENT_PATH_CHARS} characters`,
    );
  }
  if (hasControlChars(value)) {
    throw invalid("comment path must not contain control characters");
  }
  if (value.startsWith("/")) {
    throw invalid("comment path must be relative to the repository root");
  }
  const segments = value.split("/");
  if (
    segments.some((segment) =>
      segment === "" || segment === "." ||
      segment === ".."
    )
  ) {
    throw invalid(
      `comment path must have no empty, ".", or ".." segments`,
    );
  }
  return value;
}

function validateComment(value: unknown): PendingReviewCommentInput {
  const comment = expectObject(value, "comment");
  expectExactKeys(
    comment,
    COMMENT_REQUIRED_KEYS,
    COMMENT_OPTIONAL_KEYS,
    "comment",
  );
  const path = validateCommentPath(comment.path);
  const line = expectInteger(comment.line, "comment line", 1, MAX_LINE);
  if (comment.side !== "RIGHT") {
    throw invalid(`comment side must be "RIGHT"`);
  }
  if (
    typeof comment.body !== "string" || comment.body.length === 0 ||
    comment.body.length > MAX_COMMENT_BODY_CHARS
  ) {
    throw invalid(
      `comment body must be a non-empty string of at most ${MAX_COMMENT_BODY_CHARS} characters`,
    );
  }
  let start_line: number | undefined;
  if (comment.start_line !== undefined) {
    start_line = expectInteger(
      comment.start_line,
      "comment start_line",
      1,
      MAX_LINE,
    );
    if (start_line >= line) {
      throw invalid("comment start_line must be less than line");
    }
  }
  return start_line === undefined
    ? { path, line, side: "RIGHT", body: comment.body }
    : { path, line, side: "RIGHT", body: comment.body, start_line };
}

export function validatePendingReviewInput(value: unknown): PendingReviewInput {
  const input = expectObject(value, "input document");
  expectExactKeys(input, INPUT_REQUIRED_KEYS, [], "input document");
  const owner = expectPattern(input.owner, "owner", OWNER_PATTERN);
  const repo = expectPattern(input.repo, "repo", REPO_PATTERN);
  const pr = expectInteger(input.pr, "pr", 1, 2_147_483_647);
  const commit_id = expectPattern(input.commit_id, "commit_id", COMMIT_PATTERN);
  if (!Array.isArray(input.comments) || input.comments.length === 0) {
    throw invalid("comments must be a non-empty array");
  }
  if (input.comments.length > MAX_COMMENTS) {
    throw invalid(`comments must hold at most ${MAX_COMMENTS} entries`);
  }
  return {
    owner,
    repo,
    pr,
    commit_id,
    comments: input.comments.map(
      validateComment,
    ),
  };
}

export function parsePendingReviewInput(text: string): PendingReviewInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw invalid(
      `the input document is not valid JSON: ${(error as Error).message}`,
    );
  }
  return validatePendingReviewInput(parsed);
}

/** The exact two-field API payload, serialized on one line by JSON.stringify. */
export function buildPendingReviewPayload(input: PendingReviewInput): string {
  const payload = JSON.stringify({
    commit_id: input.commit_id,
    comments: input.comments.map((comment) => ({
      path: comment.path,
      line: comment.line,
      side: comment.side,
      ...(comment.start_line === undefined
        ? {}
        : { start_line: comment.start_line }),
      body: comment.body,
    })),
  });
  if (payload.length > MAX_PAYLOAD_CHARS) {
    throw new PendingReviewMutationError(
      `serialized payload is ${payload.length} characters, above the ${MAX_PAYLOAD_CHARS} limit`,
    );
  }
  return payload;
}

/** The exact body sent to the staging endpoint; nothing else is ever sent. */
export function buildTokenRequestBody(token: string): string {
  return JSON.stringify({ token });
}

export function validateTokenArg(value: unknown): string {
  if (
    typeof value !== "string" ||
    !PENDING_REVIEW_PAYLOAD_TOKEN_PATTERN.test(value)
  ) {
    throw new PendingReviewMutationError(
      "usage error: --token must be the 64-hex single-use token printed by the prepare_post_review_comments_payload tool",
    );
  }
  return value;
}

/**
 * Accepts only a bare http(s) origin: no path, query, fragment, userinfo, or
 * control characters. Returns the normalized origin; the helper appends the
 * fixed endpoint path itself, so the token can only be sent to the staging
 * endpoint.
 */
export function validateOriginArg(value: unknown): string {
  if (
    typeof value !== "string" || value.length === 0 || value.length > 2048 ||
    hasControlChars(value) || value !== value.trim()
  ) {
    throw new PendingReviewMutationError(
      "usage error: --origin must be the base URL of the MCP server, for example http://127.0.0.1:1337",
    );
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PendingReviewMutationError(
      "usage error: --origin must be a valid absolute http(s) URL",
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new PendingReviewMutationError(
      "usage error: --origin must use http or https",
    );
  }
  if (!url.hostname) {
    throw new PendingReviewMutationError(
      "usage error: --origin must include a host",
    );
  }
  if (url.username !== "" || url.password !== "") {
    throw new PendingReviewMutationError(
      "usage error: --origin must not contain credentials",
    );
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    throw new PendingReviewMutationError(
      "usage error: --origin must be a bare origin with no path; the helper appends the endpoint path itself",
    );
  }
  if (url.search !== "" || url.hash !== "") {
    throw new PendingReviewMutationError(
      "usage error: --origin must have no query or fragment",
    );
  }
  return url.origin;
}

/** Read-only head-recheck argument vector; no payload or comment text. */
export function buildGhHeadArgs(
  input: Pick<PendingReviewInput, "owner" | "repo" | "pr">,
): string[] {
  return [
    "pr",
    "view",
    String(input.pr),
    "--repo",
    `${input.owner}/${input.repo}`,
    "--json",
    "url,number,headRefOid",
  ];
}

/** Review-creation argument vector; the payload travels on stdin, never here. */
export function buildGhReviewArgs(
  input: Pick<PendingReviewInput, "owner" | "repo" | "pr">,
): string[] {
  return [
    "api",
    `repos/${input.owner}/${input.repo}/pulls/${input.pr}/reviews`,
    "--method",
    "POST",
    "--input",
    "-",
  ];
}

/** The exact public PR URL the staged identity must resolve to. */
export function expectedPrUrl(
  input: Pick<PendingReviewInput, "owner" | "repo" | "pr">,
): string {
  return `https://github.com/${input.owner}/${input.repo}/pull/${input.pr}`;
}

/**
 * The identity gate: requires the live recheck to return the staged pull
 * request number, the exact staged owner/repo/PR URL, and the exact recorded
 * 40-hex head. Refuses otherwise; no review is created.
 */
export function assertLiveHeadMatches(
  input: PendingReviewInput,
  live: unknown,
): void {
  if (!isPlainObject(live)) {
    throw new PendingReviewMutationError(
      "safety stop: the head recheck response is not a JSON object; no review was created",
    );
  }
  if (live.number !== undefined && live.number !== input.pr) {
    throw new PendingReviewMutationError(
      `safety stop: the head recheck returned pull request ${
        JSON.stringify(live.number)
      } instead of ${input.pr}; no review was created`,
    );
  }
  if (live.url !== expectedPrUrl(input)) {
    throw new PendingReviewMutationError(
      `safety stop: the head recheck returned ${
        JSON.stringify(live.url ?? null)
      } instead of the staged identity ${
        expectedPrUrl(input)
      }; no review was created`,
    );
  }
  const liveHead = live.headRefOid;
  if (typeof liveHead !== "string" || !COMMIT_PATTERN.test(liveHead)) {
    throw new PendingReviewMutationError(
      "safety stop: the head recheck returned no usable 40-hex headRefOid; no review was created",
    );
  }
  if (liveHead !== input.commit_id) {
    throw new PendingReviewMutationError(
      `safety stop: the PR head changed between verification and mutation (recorded ${input.commit_id}, live ${liveHead}); no review was created; re-run the workflow from the verification step and re-confirm every finding`,
    );
  }
}

/**
 * The returned state must be exactly PENDING. Any other post-start result
 * cannot prove the outcome; the caller classifies it as UNKNOWN.
 */
export function assertCreatedStateIsPending(response: unknown): void {
  const state = isPlainObject(response) ? response.state : undefined;
  if (state !== "PENDING") {
    throw new PendingReviewMutationError(
      `the created review state is ${
        JSON.stringify(state ?? null)
      } instead of exact "PENDING", so the outcome cannot be proven`,
    );
  }
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/**
 * Outcome classification for one gh invocation. `unstarted` proves the
 * process never ran. `interrupted` means the process started but its result
 * was lost (timeout or collection failure), which proves nothing about a
 * mutation.
 */
type GhOutcome =
  | { phase: "unstarted"; message: string }
  | { phase: "ran"; code: number; stdout: string; stderr: string }
  | { phase: "interrupted"; message: string };

async function runGh(args: string[], stdin?: string): Promise<GhOutcome> {
  let child: Deno.ChildProcess;
  try {
    const command = new Deno.Command("gh", {
      args,
      stdin: stdin === undefined ? "null" : "piped",
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(GH_TIMEOUT_MS),
    });
    child = command.spawn();
  } catch (error) {
    return { phase: "unstarted", message: errorMessage(error) };
  }
  if (stdin !== undefined) {
    const writer = child.stdin.getWriter();
    try {
      await writer.write(encoder.encode(stdin));
      await writer.close();
    } catch {
      // gh closed its stdin early; its exit status still tells the truth.
    }
  }
  try {
    const output = await child.output();
    return {
      phase: "ran",
      code: output.code,
      stdout: decoder.decode(output.stdout),
      stderr: decoder.decode(output.stderr),
    };
  } catch (error) {
    return { phase: "interrupted", message: errorMessage(error) };
  }
}

/** The mandated follow-up for an UNKNOWN mutation outcome. */
export const UNKNOWN_OUTCOME_RECONCILIATION_INSTRUCTION =
  "outcome unknown: the review-creation POST was started but its result could not be proven, so the review may or may not exist. Never retry the mutation. Perform read-only reconciliation of the authenticated user's pending reviews for this exact PR and head before any renewed approval or staging; never delete, submit, or create another review";

/**
 * Retrieves the staged document with exactly one POST. No retry: a spent,
 * expired, or unknown token is a terminal input error.
 */
export async function fetchStagedDocument(
  origin: string,
  token: string,
): Promise<PendingReviewInput> {
  let response: Response;
  try {
    response = await fetch(`${origin}${PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: buildTokenRequestBody(token),
      signal: AbortSignal.timeout(RETRIEVAL_TIMEOUT_MS),
    });
  } catch (error) {
    throw new PendingReviewMutationError(
      `input error: could not reach the staging endpoint at ${origin}${PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH}: ${
        (error as Error).message
      }`,
    );
  }
  if (!response.ok) {
    throw new PendingReviewMutationError(
      `input error: the staging endpoint returned HTTP ${response.status}; the token is unknown, spent, or expired: stage the payload again after renewed user approval`,
    );
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new PendingReviewMutationError(
      "input error: the staging endpoint returned a non-JSON body",
    );
  }
  if (!isPlainObject(parsed) || !("document" in parsed)) {
    throw new PendingReviewMutationError(
      "input error: the staging endpoint response carries no document",
    );
  }
  return validatePendingReviewInput(parsed.document);
}

function printUsage(problem: string): void {
  console.error(
    `usage error: ${problem}\n` +
      `usage: deno run --allow-net --allow-run=gh pending_review_mutation.ts --token <64-hex token> --origin <MCP server origin>`,
  );
}

function reportHeadDrift(input: PendingReviewInput, outcome: GhOutcome): void {
  if (outcome.phase !== "ran" || outcome.code !== 0) {
    const detail = outcome.phase === "ran"
      ? `gh exit ${outcome.code}`
      : outcome.message;
    console.error(
      `warning: the post-create head check could not run (${detail}); verify the PR head yourself`,
    );
    return;
  }
  try {
    const live = JSON.parse(outcome.stdout) as { headRefOid?: unknown };
    if (live.headRefOid !== input.commit_id) {
      console.error(
        `warning: the PR head advanced after the review was created (created at ${input.commit_id}, now ${
          String(live.headRefOid)
        }); the review stays PENDING and no corrective action is taken`,
      );
    }
  } catch {
    console.error(
      "warning: the post-create head check returned a non-JSON body; verify the PR head yourself",
    );
  }
}

export async function main(argv: string[]): Promise<number> {
  let token: string | undefined;
  let origin: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--token") {
      token = argv[++index];
      if (token === undefined) {
        printUsage("--token requires the staged 64-hex token");
        return 2;
      }
    } else if (arg === "--origin") {
      origin = argv[++index];
      if (origin === undefined) {
        printUsage("--origin requires the MCP server origin");
        return 2;
      }
    } else {
      printUsage(`unknown argument: ${arg}`);
      return 2;
    }
  }
  if (token === undefined) {
    printUsage("--token <64-hex token> is required");
    return 2;
  }
  if (origin === undefined) {
    printUsage("--origin <MCP server origin> is required");
    return 2;
  }
  try {
    validateTokenArg(token);
    origin = validateOriginArg(origin);
  } catch (error) {
    console.error(errorMessage(error));
    return 2;
  }

  let input: PendingReviewInput;
  try {
    input = await fetchStagedDocument(origin, token);
  } catch (error) {
    console.error(errorMessage(error));
    return 1;
  }
  try {
    buildPendingReviewPayload(input);
  } catch (error) {
    console.error(errorMessage(error));
    return 1;
  }

  const headResult = await runGh(buildGhHeadArgs(input));
  if (headResult.phase !== "ran") {
    console.error(
      `gh failed during the head recheck: ${headResult.message}; no review was created`,
    );
    return 4;
  }
  if (headResult.code !== 0) {
    console.error(
      `gh failed during the head recheck (exit ${headResult.code}): ${
        headResult.stderr.trim().slice(0, 2000)
      }; no review was created`,
    );
    return 4;
  }
  let live: unknown;
  try {
    live = JSON.parse(headResult.stdout);
  } catch {
    console.error(
      "gh failed during the head recheck: the response is not JSON; no review was created",
    );
    return 4;
  }
  try {
    assertLiveHeadMatches(input, live);
  } catch (error) {
    console.error(errorMessage(error));
    return 3;
  }

  const postResult = await runGh(
    buildGhReviewArgs(input),
    buildPendingReviewPayload(input),
  );
  if (postResult.phase === "unstarted") {
    console.error(
      `gh failed while creating the review: the process could not be started (${postResult.message}); the POST never started, so no review was created`,
    );
    return 4;
  }
  if (postResult.phase === "interrupted") {
    console.error(
      `${UNKNOWN_OUTCOME_RECONCILIATION_INSTRUCTION} (${postResult.message})`,
    );
    return 6;
  }
  if (postResult.code !== 0) {
    console.error(
      `${UNKNOWN_OUTCOME_RECONCILIATION_INSTRUCTION} (gh exited ${postResult.code}: ${
        postResult.stderr.trim().slice(0, 2000)
      })`,
    );
    return 6;
  }
  let response: unknown;
  try {
    response = JSON.parse(postResult.stdout);
  } catch {
    console.error(
      `${UNKNOWN_OUTCOME_RECONCILIATION_INSTRUCTION} (the POST returned a non-JSON response, so exact PENDING state cannot be proven)`,
    );
    return 6;
  }
  try {
    assertCreatedStateIsPending(response);
  } catch (error) {
    console.error(
      `${UNKNOWN_OUTCOME_RECONCILIATION_INSTRUCTION} (${errorMessage(error)})`,
    );
    return 6;
  }
  console.log(postResult.stdout.trim());

  try {
    reportHeadDrift(input, await runGh(buildGhHeadArgs(input)));
  } catch (error) {
    console.error(
      `warning: the post-create head check failed: ${errorMessage(error)}`,
    );
  }
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main(Deno.args));
}
