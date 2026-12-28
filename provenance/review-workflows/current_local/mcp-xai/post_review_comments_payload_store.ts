/**
 * Short-lived server-side store for validated pending-review payloads.
 *
 * The MCP staging tool stores strictly validated documents; the pending-review
 * payload route served by the production Hono app in `server.ts` consumes
 * them. The route lives on the published MCP endpoint, so retrieval is
 * authorized by the token alone (bearer). This is the honest threat model and
 * it is stated as such: a staged payload is inert data (no credentials, no
 * GitHub capability, no endpoint executes it), so a bearer token over the
 * server's network surface is acceptable. Anyone who holds a live token can
 * consume it once and learn the staged comments; they gain no GitHub
 * authority. The token is 64-hex opaque, single-use (retrieval deletes the
 * entry), expires after a short TTL, and the vault is bounded. Retrieval
 * hands back the exact validated document and nothing else.
 *
 * Exposure, stated accurately (no secrecy is enforced for the token): the
 * token is model-visible, travels in the helper's command line, and can enter
 * conversation transcripts, process listings, command logs, or shell history.
 * It grants one-time read and consumption of the staged payload and carries
 * no GitHub authority.
 */
import {
  buildPendingReviewPayload,
  type PendingReviewInput,
  PendingReviewMutationError,
  validatePendingReviewInput,
} from "./post_pending_review_mutation.ts";

/** Path served by the production app; consumed by the mutation helper. */
export const PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH =
  "/internal/pending-review-payload";

export const PENDING_REVIEW_PAYLOAD_TTL_MS = 10 * 60_000;
export const PENDING_REVIEW_PAYLOAD_MAX_ENTRIES = 64;

/** Exact accepted token shape; anything else is a generic bad request. */
export const PENDING_REVIEW_PAYLOAD_TOKEN_PATTERN = /^[0-9a-f]{64}$/;

/** Request-body cap for the payload route, far above any valid request. */
export const PENDING_REVIEW_PAYLOAD_MAX_REQUEST_BODY_CHARS = 4096;

export interface StagedPendingReviewPayloadSummary {
  token: string;
  owner: string;
  repo: string;
  pr: number;
  commit_id: string;
  commentCount: number;
  commentLocations: string[];
  expiresInSeconds: number;
}

interface StagedEntry {
  document: PendingReviewInput;
  expiresAt: number;
}

const staged = new Map<string, StagedEntry>();

/** 32 random bytes as 64 hex characters: opaque and free of shell syntax. */
function newToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function sweepExpired(now: number): void {
  for (const [token, entry] of staged) {
    if (entry.expiresAt <= now) staged.delete(token);
  }
}

/**
 * Validates the input document, builds the exact API payload once to bound
 * its size, and stages it. Returns the opaque token and a bounded summary
 * that never includes comment bodies. The TTL override exists for tests.
 */
export function stagePendingReviewPayload(
  value: unknown,
  ttlMs: number = PENDING_REVIEW_PAYLOAD_TTL_MS,
): StagedPendingReviewPayloadSummary {
  const document = validatePendingReviewInput(value);
  buildPendingReviewPayload(document);
  const now = Date.now();
  sweepExpired(now);
  if (staged.size >= PENDING_REVIEW_PAYLOAD_MAX_ENTRIES) {
    throw new PendingReviewMutationError(
      `staging store is full (${PENDING_REVIEW_PAYLOAD_MAX_ENTRIES} entries); retry after the ${
        PENDING_REVIEW_PAYLOAD_TTL_MS / 1000
      }s TTL`,
    );
  }
  const token = newToken();
  staged.set(token, {
    document,
    expiresAt: now + ttlMs,
  });
  return {
    token,
    owner: document.owner,
    repo: document.repo,
    pr: document.pr,
    commit_id: document.commit_id,
    commentCount: document.comments.length,
    commentLocations: document.comments.map((comment) =>
      comment.start_line === undefined
        ? `${comment.path}:${comment.line}`
        : `${comment.path}:${comment.start_line}-${comment.line}`
    ),
    expiresInSeconds: PENDING_REVIEW_PAYLOAD_TTL_MS / 1000,
  };
}

/** Single-use consume: returns the document once, then the token is spent. */
export function consumePendingReviewPayload(
  token: unknown,
): PendingReviewInput | undefined {
  if (typeof token !== "string") return undefined;
  const entry = staged.get(token);
  if (entry === undefined) return undefined;
  staged.delete(token);
  if (entry.expiresAt <= Date.now()) return undefined;
  return entry.document;
}

/** Test hook: current staged entry count. */
export function stagedPendingReviewPayloadCount(): number {
  return staged.size;
}
