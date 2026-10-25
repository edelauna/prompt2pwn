/**
 * Structured, testable policy objects for the lightweight Zoo Code
 * single-parent review workflow rendered by `prompts/zoo_code_review.ts`.
 *
 * Everything the lightweight workflow claims about evidence collection,
 * budget accounting, dirty-snapshot fingerprinting, remote-artifact
 * provenance, CI ownership, and verdict selection is defined here as data
 * and rendered into the workflow, so the instruction text and the
 * enforcement helpers cannot drift apart. Pure constants and pure functions
 * only: no I/O, no state, no delegation.
 *
 * PR evidence is shaped as ONE shared gate plus TWO continuations: the gate
 * captures authenticated local repo identity, local HEAD, and exactly one
 * scoped REST metadata request; the executor then selects either the
 * exact-local continuation or the remote-only continuation. Metadata never
 * repeats. Rollup, required-check, and CodeRabbit collection are conditional,
 * enumerated optional items governed by a one-optional-action reservation.
 */

// ---------------------------------------------------------------------------
// Budget policy (per executed program/API request, never per shell wrapper)
// ---------------------------------------------------------------------------

/** Hard ceiling on read-only evidence units for the lightweight workflow.
 * Sized so the mandatory snapshot path (shared gate + either continuation,
 * at most 3 + 6 = 9 units) always leaves room for at least one optional
 * action, while the explicitly selected optional CI/CodeRabbit evidence
 * bundle (3 units) still fits the ceiling. The default (mandatory) path
 * consumes less than the ceiling; only a deliberately selected optional
 * action may reach it. */
export const MAX_ZOO_REVIEW_EVIDENCE_UNITS = 12;

/** At least this many units stay reserved after the mandatory plan for
 * exactly one selected optional action: the CI/CodeRabbit evidence bundle OR
 * the single targeted validation — never both. */
export const MIN_ZOO_REVIEW_RESERVED_EVIDENCE_UNITS = 1;

/** Units consumed by the full optional CI/CodeRabbit evidence bundle
 * (`pr-check-rollup`, `pr-required-checks`, `pr-coderabbit-provenance`). */
export const ZOO_PR_OPTIONAL_ACTION_CI_EVIDENCE_UNITS = 3;

/** Units consumed by the single targeted validation (the other optional
 * action candidate). */
export const ZOO_PR_OPTIONAL_ACTION_VALIDATION_UNITS = 1;

/** At most one dynamic validation target is ever executed. */
export const MAX_ZOO_REVIEW_VALIDATION_TARGETS = 1;

/** A mandatory plan reserves at least one optional-action unit only when the
 * mandatory units plus the reservation fit the ceiling. */
export function zooBudgetReservesOneOptionalAction(
  mandatoryUnits: number,
): boolean {
  return mandatoryUnits + MIN_ZOO_REVIEW_RESERVED_EVIDENCE_UNITS <=
    MAX_ZOO_REVIEW_EVIDENCE_UNITS;
}

/** Whether the mandatory units plus one specific optional action fit the
 * ceiling. When the two candidate optional actions (CI/CodeRabbit evidence
 * bundle and targeted validation) cannot both fit, the workflow requires
 * INCONCLUSIVE/ESCALATE rather than silent omission. */
export function zooBudgetAdmitsOptionalAction(
  mandatoryUnits: number,
  optionalUnits: number,
): boolean {
  return mandatoryUnits + optionalUnits <= MAX_ZOO_REVIEW_EVIDENCE_UNITS;
}

/** Compound operators that may never appear inside an enumerated evidence
 * item; chaining through them to hide executed programs is prohibited. */
const FORBIDDEN_COMPOUND_OPERATORS = [
  "&&",
  "||",
  ";",
  "|&",
  "$(",
  "`",
  "\n",
  "\r",
] as const;

export interface ZooEvidenceItem {
  /** Stable identifier used by tests and the rendered plan. */
  id: string;
  /** What this item collects, in one clause. */
  purpose: string;
  /** Exact program executed. Each program execution is one budget unit. */
  program: string;
  /** Fixed argument vector; never contains compound operators. */
  args: readonly string[];
  /** Data captured by this item. */
  captures: readonly string[];
  /** Budget units consumed (1 normally; >1 only when the item legitimately
   * executes more than one program, e.g. a two-stage pipeline). */
  unitCost: number;
  /** When this item runs; omitted means always, in plan order. */
  condition?: string;
  /** Optional items never run by default: each runs only when selected as
   * the workflow's single optional action (CI/CodeRabbit evidence collection
   * OR targeted validation) and only while the budget reservation holds. */
  optional?: boolean;
}

export interface ZooEvidencePlan {
  mode: "branch" | "pr-gate" | "pr-exact-local" | "pr-remote-only";
  items: readonly ZooEvidenceItem[];
}

/** Total budget units a plan consumes when every enumerated item executes
 * (the plan's maximum). */
export function zooEvidencePlanUnits(plan: ZooEvidencePlan): number {
  return plan.items.reduce((sum, item) => sum + item.unitCost, 0);
}

/** Budget units consumed by the plan's mandatory (non-optional) items — the
 * default consumption when no optional action is selected. */
export function zooPlanMandatoryUnits(plan: ZooEvidencePlan): number {
  return plan.items
    .filter((item) => item.optional !== true)
    .reduce((sum, item) => sum + item.unitCost, 0);
}

/** Budget units consumed by the plan's optional items (the optional-action
 * candidates enumerated inside the plan). */
export function zooPlanOptionalUnits(plan: ZooEvidencePlan): number {
  return plan.items
    .filter((item) => item.optional === true)
    .reduce((sum, item) => sum + item.unitCost, 0);
}

/** A plan is budget-coherent only when its maximum enumerated units fit the
 * ceiling. */
export function zooPlanIsWithinBudget(plan: ZooEvidencePlan): boolean {
  return zooEvidencePlanUnits(plan) <= MAX_ZOO_REVIEW_EVIDENCE_UNITS;
}

/** Returns the first forbidden compound operator embedded in an item, if any.
 * Used by tests to prove the enumerated plans never smuggle commands. */
export function findForbiddenCompoundOperator(
  item: ZooEvidenceItem,
): string | null {
  const haystack = [item.program, ...item.args].join(" ");
  for (const operator of FORBIDDEN_COMPOUND_OPERATORS) {
    if (haystack.includes(operator)) return operator;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Branch evidence plan: complete base→HEAD + stage boundary + untracked set
// ---------------------------------------------------------------------------

const HASH_CONDITION =
  "fed the already-captured bytes via stdin; if the harness cannot feed captured bytes and the source command must be re-executed in a pipeline, every re-executed program consumes an additional budget unit";

/** Branch/ref/SHA targets: captures the exact snapshot identity, the full
 * committed patch over the resolved merge-base, both stage-boundary patches,
 * and an untracked inventory that is individually hash-verified. */
export const ZOO_BRANCH_EVIDENCE_PLAN: ZooEvidencePlan = {
  mode: "branch",
  items: [
    {
      id: "branch-head",
      purpose: "Resolve the exact 40-hex HEAD SHA of the reviewed snapshot.",
      program: "git",
      args: ["rev-parse", "HEAD"],
      captures: ["exact HEAD SHA"],
      unitCost: 1,
    },
    {
      id: "branch-status",
      purpose:
        "Capture porcelain status metadata and the complete untracked inventory.",
      program: "git",
      args: ["status", "--porcelain=v1", "--untracked-files=all"],
      captures: ["porcelain status metadata", "per-file untracked inventory"],
      unitCost: 1,
    },
    {
      id: "branch-merge-base",
      purpose: "Resolve the merge-base of HEAD with the comparison target.",
      program: "git",
      args: ["merge-base", "HEAD", "<target>"],
      captures: ["exact 40-hex merge-base SHA"],
      unitCost: 1,
    },
    {
      id: "branch-committed-patch",
      purpose:
        "Capture the full committed patch over the merge-base, including deleted-file preimages as patch text.",
      program: "git",
      args: ["diff", "<merge-base>..HEAD"],
      captures: [
        "full committed patch bytes",
        "deleted preimages as patch text",
      ],
      unitCost: 1,
    },
    {
      id: "branch-staged-patch",
      purpose:
        "Capture the staged patch: the stage boundary between HEAD and the index.",
      program: "git",
      args: ["diff", "--cached"],
      captures: ["full staged patch bytes", "staged deletion preimages"],
      unitCost: 1,
    },
    {
      id: "branch-unstaged-patch",
      purpose:
        "Capture the unstaged patch: worktree changes relative to the index.",
      program: "git",
      args: ["diff"],
      captures: ["full unstaged patch bytes"],
      unitCost: 1,
    },
    {
      id: "branch-committed-patch-hash",
      purpose:
        "Digest the captured committed patch bytes for the dirty fingerprint.",
      program: "git",
      args: ["hash-object", "--stdin"],
      captures: ["digest of the committed patch bytes"],
      unitCost: 1,
      condition: HASH_CONDITION,
    },
    {
      id: "branch-staged-patch-hash",
      purpose:
        "Digest the captured staged patch bytes for the dirty fingerprint.",
      program: "git",
      args: ["hash-object", "--stdin"],
      captures: ["digest of the staged patch bytes"],
      unitCost: 1,
      condition: HASH_CONDITION,
    },
    {
      id: "branch-unstaged-patch-hash",
      purpose:
        "Digest the captured unstaged patch bytes for the dirty fingerprint.",
      program: "git",
      args: ["hash-object", "--stdin"],
      captures: ["digest of the unstaged patch bytes"],
      unitCost: 1,
      condition: HASH_CONDITION,
    },
    {
      id: "branch-untracked-hashes",
      purpose:
        "Digest every relevant untracked file's content, keyed by path, in one read-only batch.",
      program: "git",
      args: ["hash-object", "--stdin-paths"],
      captures: ["content digest per untracked file, keyed by sorted path"],
      unitCost: 1,
      condition:
        "fed the sorted relevant untracked paths from the porcelain inventory via stdin; every relevant untracked file must be covered, or the snapshot fails closed",
    },
  ],
};

// ---------------------------------------------------------------------------
// Host gh compatibility fixtures (2.45.0) and the portable REST metadata path
// ---------------------------------------------------------------------------

/** Fields host `gh` 2.45.0 advertises for `gh pr view --json` (captured from
 * the CLI's own field listing on the target host). `headRefOid` is available
 * for the conditional check-rollup item; `baseRefOid` is NOT advertised, so
 * any `--json baseRefOid,...` request fails atomically on this host. PR
 * metadata therefore flows exclusively through the portable single-request
 * REST path below — no capability probing, no fallback, and no plan ever
 * requests `baseRefOid`. The advertised `statusCheckRollup` shape on this
 * host carries NO required-check flags: requiredness never comes from the
 * rollup. */
export const GH_2_45_PR_VIEW_JSON_FIELDS: {
  advertised: readonly string[];
  absent: readonly string[];
} = {
  advertised: [
    "additions",
    "assignees",
    "author",
    "autoMergeRequest",
    "baseRefName",
    "body",
    "changedFiles",
    "closed",
    "closedAt",
    "comments",
    "commits",
    "createdAt",
    "deletions",
    "files",
    "headRefName",
    "headRefOid",
    "headRepository",
    "headRepositoryOwner",
    "id",
    "isCrossRepository",
    "isDraft",
    "labels",
    "latestReviews",
    "maintainerCanModify",
    "mergeCommit",
    "mergeStateStatus",
    "mergeable",
    "mergedAt",
    "mergedBy",
    "milestone",
    "number",
    "potentialMergeCommit",
    "projectCards",
    "projectItems",
    "reactionGroups",
    "reviewDecision",
    "reviewRequests",
    "reviews",
    "state",
    "statusCheckRollup",
    "title",
    "updatedAt",
    "url",
  ],
  absent: ["baseRefOid"],
} as const;

/** Flags host `gh` 2.45.0 supports for `gh pr checks` (verified against the
 * installed CLI's own flag listing on the target host): `--required` exists
 * and filters server-side to required checks; `--json` does NOT exist on
 * this host. Required-check evidence therefore uses the portable
 * `gh pr checks <number> --repo <owner>/<repo> --required` invocation with
 * the documented TSV parsing in `parseZooRequiredChecksOutput` — no
 * capability probing, no fallback. */
export const GH_2_45_PR_CHECKS_FLAGS: {
  available: readonly string[];
  unavailable: readonly string[];
} = {
  available: [
    "--fail-fast",
    "--interval",
    "--required",
    "--watch",
    "--web",
    "--repo",
  ],
  unavailable: ["--json"],
} as const;

/** The one jq projection every PR metadata item uses. It returns stable,
 * immutable facts only: PR number, canonical URL, base repository identity,
 * base SHA (the comparison base), head SHA, the nullable head repository
 * identity (null when the fork was deleted), and the nullable derived
 * cross-repository flag (null when the head repository is gone; derived
 * case-insensitively when present). It is a single shell argument with no
 * interpolation, identical on every gh that can run `gh api` (the embedded
 * jq on host gh 2.45.0 supports `ascii_downcase`). */
export const ZOO_PR_REST_METADATA_JQ =
  "{number:.number,url:.html_url,base_repo:.base.repo.full_name,base_sha:.base.sha,head_sha:.head.sha,head_repo:(.head.repo.full_name // null),cross_repo:(if .head.repo==null then null else ((.head.repo.full_name|ascii_downcase) != (.base.repo.full_name|ascii_downcase)) end)}";

/** The exact `gh api` argument vector for PR metadata: one portable REST
 * request, explicitly scoped by the endpoint path to the target repository
 * and number (<owner>/<repo>/<number> are validated literals from the
 * normalized target, never ambient repository context). */
export const ZOO_PR_REST_METADATA_ARGS = [
  "api",
  "--hostname",
  "github.com",
  "repos/<owner>/<repo>/pulls/<number>",
  "--jq",
  ZOO_PR_REST_METADATA_JQ,
] as const;

/** JSON fields requested by the conditional exact-head check-rollup item —
 * both advertised by host gh 2.45.0 (`baseRefOid` is never requested; the
 * rollup carries no required-check flags on this host). */
export const ZOO_CHECK_ROLLUP_JSON_FIELDS = "headRefOid,statusCheckRollup";

/** The jq projection for the one bounded CodeRabbit provenance request: it
 * projects the PR's review artifacts (first page) to the five verifiable
 * provenance fields the GitHub API review-artifact shape provides —
 * authenticated author/app identity (login + account type), artifact ID,
 * associated head/commit SHA (commit_id), submission time, and URL. One
 * single shell argument with no interpolation. */
export const ZOO_PR_REVIEW_PROVENANCE_JQ =
  "[.[] | {id:.id,author:(.user.login // null),author_type:(.user.type // null),associated_sha:(.commit_id // null),submitted_at:(.submitted_at // null),url:.html_url}]";

/** The exact `gh api` argument vector for the bounded CodeRabbit provenance
 * request, explicitly scoped by the endpoint path to the target repository
 * and number. One request, first page — never paginated further. */
export const ZOO_PR_REVIEW_PROVENANCE_ARGS = [
  "api",
  "--hostname",
  "github.com",
  "repos/<owner>/<repo>/pulls/<number>/reviews",
  "--jq",
  ZOO_PR_REVIEW_PROVENANCE_JQ,
] as const;

// ---------------------------------------------------------------------------
// Case-insensitive identity comparison (owner/repo slugs and canonical URLs)
// ---------------------------------------------------------------------------

/** Case-insensitive canonical comparison of two GitHub owner/repo slugs.
 * GitHub slugs are matched case-insensitively; whitespace is never legal in
 * a slug and is trimmed only as input hygiene. */
export function zooSlugEquals(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Case-insensitive comparison of a canonical PR URL against the normalized
 * target: scheme, host, and `/pull/` are exact; owner/repo compare
 * case-insensitively; the PR number is exact. */
export function zooCanonicalPrUrlMatches(
  url: string,
  target: { owner: string; repo: string; number: string },
): boolean {
  const match = url.match(
    /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)$/,
  );
  if (match === null) return false;
  return zooSlugEquals(match[1], target.owner) &&
    zooSlugEquals(match[2], target.repo) &&
    match[3] === target.number;
}

// ---------------------------------------------------------------------------
// Shared PR evidence gate: identity + local HEAD + exactly one REST request
// ---------------------------------------------------------------------------

/** Shared PR evidence gate: exactly three units, executed unchanged for every
 * PR target before any continuation is selected. It captures the
 * authenticated local repository identity, the local HEAD SHA, and — with
 * exactly one scoped REST request — the PR's immutable metadata. Both
 * continuations consume this gate; metadata is never requested twice. */
export const ZOO_PR_SHARED_GATE_PLAN: ZooEvidencePlan = {
  mode: "pr-gate",
  items: [
    {
      id: "pr-repo-identity",
      purpose:
        "Resolve the authenticated repository identity of the local workspace.",
      program: "gh",
      args: ["repo", "view", "--json", "nameWithOwner"],
      captures: ["authenticated local repository identity (nameWithOwner)"],
      unitCost: 1,
    },
    {
      id: "pr-local-head",
      purpose: "Resolve the local HEAD SHA for the exact-match verification.",
      program: "git",
      args: ["rev-parse", "HEAD"],
      captures: ["local HEAD SHA"],
      unitCost: 1,
    },
    {
      id: "pr-rest-metadata",
      purpose:
        "Resolve the PR's immutable facts with one portable REST request that works on every gh able to run `gh api` (legacy `gh pr view --json` metadata requests fail atomically on hosts such as gh 2.45.0 whose advertised field set lacks the comparison-base field), explicitly scoped to the target repository and number by the endpoint path.",
      program: "gh",
      args: [...ZOO_PR_REST_METADATA_ARGS],
      captures: [
        "PR number (re-validated against the target before trust)",
        "canonical PR URL (html_url, re-validated against the target; preserved as the reporting identity after validation)",
        "base repository identity (base.repo.full_name, the comparison-base repository)",
        "PR base SHA (base.sha, the comparison base)",
        "PR head SHA (head.sha)",
        "nullable head repository identity (null when the fork was deleted)",
        "nullable derived cross-repository flag (case-insensitively derived; null when the head repository is deleted)",
      ],
      unitCost: 1,
    },
  ],
};

// ---------------------------------------------------------------------------
// PR continuations: exact-local or remote-only, after the shared gate
// ---------------------------------------------------------------------------

/** Exact-local continuation (after the shared gate validated the target,
 * coherence, local repo identity, and exact local/REST head equality): the
 * six mandatory units capture the complete local snapshot. The three
 * optional units enumerate the CI/CodeRabbit evidence bundle; they run only
 * when that bundle is the workflow's single selected optional action and the
 * budget reservation holds. */
export const ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN: ZooEvidencePlan = {
  mode: "pr-exact-local",
  items: [
    {
      id: "pr-status",
      purpose:
        "Capture porcelain status metadata and the complete untracked inventory of the matched local snapshot.",
      program: "git",
      args: ["status", "--porcelain=v1", "--untracked-files=all"],
      captures: ["porcelain status metadata", "per-file untracked inventory"],
      unitCost: 1,
    },
    {
      id: "pr-diff",
      purpose:
        "Capture the complete PR patch from the GitHub API, including deleted-file preimages as patch text, explicitly scoped to the target repository with --repo (never the ambient repository) and uncolored with --color never; both flags exist in gh 2.45.0.",
      program: "gh",
      args: [
        "pr",
        "diff",
        "<number>",
        "--repo",
        "<owner>/<repo>",
        "--color",
        "never",
      ],
      captures: ["full PR patch bytes", "deleted preimages as patch text"],
      unitCost: 1,
    },
    {
      id: "pr-diff-hash",
      purpose: "Digest the captured PR patch bytes for the dirty fingerprint.",
      program: "git",
      args: ["hash-object", "--stdin"],
      captures: ["digest of the PR patch bytes"],
      unitCost: 1,
      condition: HASH_CONDITION,
    },
    {
      id: "pr-staged-patch",
      purpose:
        "Capture the staged patch of the matched local snapshot (stage boundary).",
      program: "git",
      args: ["diff", "--cached"],
      captures: ["full staged patch bytes"],
      unitCost: 1,
    },
    {
      id: "pr-unstaged-patch",
      purpose:
        "Capture the unstaged patch of the matched local snapshot (worktree vs index).",
      program: "git",
      args: ["diff"],
      captures: ["full unstaged patch bytes"],
      unitCost: 1,
    },
    {
      id: "pr-untracked-hashes",
      purpose:
        "Digest every relevant untracked file's content, keyed by path, in one read-only batch.",
      program: "git",
      args: ["hash-object", "--stdin-paths"],
      captures: ["content digest per untracked file, keyed by sorted path"],
      unitCost: 1,
      condition:
        "fed the sorted relevant untracked paths from the porcelain inventory via stdin; every relevant untracked file must be covered, or the snapshot fails closed",
    },
    {
      id: "pr-check-rollup",
      purpose:
        "Collect the PR's current check rollup, explicitly scoped to the target repository, as general current-checks evidence. On gh 2.45.0 this rollup carries no required-check flags; requiredness never comes from it.",
      program: "gh",
      args: [
        "pr",
        "view",
        "<number>",
        "--repo",
        "<owner>/<repo>",
        "--json",
        ZOO_CHECK_ROLLUP_JSON_FIELDS,
      ],
      captures: [
        "the rollup's own headRefOid (must equal the captured REST head SHA before any entry is considered)",
        "statusCheckRollup entries: check names, statuses, conclusions, details URLs, completion times (no required flags exist on gh 2.45.0)",
      ],
      unitCost: 1,
      optional: true,
      condition:
        "part of the single selected optional CI/CodeRabbit evidence action and only after the shared gate validated the target, the nullable fork metadata is coherent, the local repository identity matches the API base repository identity, and the local HEAD SHA equals the REST head SHA (the exact-local selection); if the returned headRefOid differs from the captured REST head SHA, every rollup entry is stale evidence (never a CI failure) and the mismatch is recorded",
    },
    {
      id: "pr-required-checks",
      purpose:
        "Collect required-check status with server-side requiredness filtering: `gh pr checks --required` (the `--json` flag does not exist on gh 2.45.0), explicitly scoped to the target repository, parsed per the documented TSV (name, state, elapsed, URL, remark).",
      program: "gh",
      args: [
        "pr",
        "checks",
        "<number>",
        "--repo",
        "<owner>/<repo>",
        "--required",
      ],
      captures: [
        "one TSV line per required check: name, state (pass/fail/skipping/pending), elapsed time, details URL, optional remark (parsed by parseZooRequiredChecksOutput)",
        "a parsed state of exactly `fail` on a required check is the only required-check failure signal",
      ],
      unitCost: 1,
      optional: true,
      condition:
        "part of the same single selected optional CI/CodeRabbit evidence action, only after pr-check-rollup confirmed its headRefOid equals the captured REST head SHA immediately before this read (the exact-head binding: this command carries no head SHA of its own on gh 2.45.0); a required check in `fail` state is a current required-check failure tied to the captured REST head SHA only while that gate held; `pass`, `skipping`, and `pending` never fail the review",
    },
    {
      id: "pr-coderabbit-provenance",
      purpose:
        "One bounded CodeRabbit provenance request: list the PR's review artifacts (first page) with the five verifiable provenance fields GitHub API review artifacts provide — authenticated author/app identity, artifact ID, associated SHA, submission time, and URL.",
      program: "gh",
      args: [
        "api",
        "--hostname",
        "github.com",
        "repos/<owner>/<repo>/pulls/<number>/reviews",
        "--jq",
        ZOO_PR_REVIEW_PROVENANCE_JQ,
      ],
      captures: [
        "per review artifact: ID, author/app identity and account type, associated head/commit SHA (commit_id), submitted time, and URL (parsed by parseZooPrReviewProvenance)",
        "bot-authored artifacts attributable to the captured REST head SHA; artifacts with no associated SHA stay unattributed",
      ],
      unitCost: 1,
      optional: true,
      condition:
        "part of the single selected optional CI/CodeRabbit evidence action, only after the shared gate validated the target and captured the REST head SHA; this is one bounded first-page request; comment artifacts that carry no SHA (for example issue comments) are never fetched as attributable evidence and remain unattributed",
    },
  ],
};

/** Remote-only continuation (anything that is not the exact-local
 * selection): the local workspace does not exactly match the PR
 * repository/head, so local code must not be reviewed. Exactly one bounded
 * read-only remote operation retrieves the complete changed-file patch
 * (with deleted preimages) and serves as the file-content substitute;
 * content not recoverable from it is a coverage gap and, if it cannot
 * support the semantic review, the verdict is INCONCLUSIVE. */
export const ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN: ZooEvidencePlan = {
  mode: "pr-remote-only",
  items: [
    {
      id: "pr-remote-diff",
      purpose:
        "Retrieve the complete PR patch in the single bounded remote evidence operation; it substitutes for local file contents. Explicitly scoped to the target repository with --repo and uncolored with --color never (both flags exist in gh 2.45.0).",
      program: "gh",
      args: [
        "pr",
        "diff",
        "<number>",
        "--repo",
        "<owner>/<repo>",
        "--color",
        "never",
      ],
      captures: [
        "full PR patch bytes",
        "changed-file contents reachable from the patch",
        "deleted preimages as patch text",
      ],
      unitCost: 1,
    },
  ],
};

/** All enumerated plans must fit the evidence budget; tests enforce this. */
export const ZOO_REVIEW_EVIDENCE_PLANS: readonly ZooEvidencePlan[] = [
  ZOO_BRANCH_EVIDENCE_PLAN,
  ZOO_PR_SHARED_GATE_PLAN,
  ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
  ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN,
];

export type ZooPrEvidenceMode = "pr-exact-local" | "pr-remote-only";

/** Verified-facts input selecting the PR continuation after the shared gate
 * executed and validated its prefix. */
export interface ZooPrContinuationInput {
  /** The REST metadata request succeeded, parsed, and matched the normalized
   * target (target identity valid). */
  targetIdentityValid: boolean;
  /** The authenticated local repository identity matches the API base
   * repository identity (case-insensitive canonical slug comparison). */
  localRepositoryMatchesApiBaseRepo: boolean;
  /** The local HEAD SHA equals the REST head SHA exactly. */
  localHeadEqualsRestHead: boolean;
  /** The nullable fork metadata is coherent: head_repo and cross_repo are
   * null together (deleted fork), or both present with cross_repo equal to
   * the case-insensitive comparison of the head repo versus the base repo. */
  forkMetadataCoherent: boolean;
  /** The head repository identity is null (the fork was deleted): even a
   * locally matching snapshot cannot use local files. */
  headRepositoryDeleted: boolean;
}

/** Selects the PR continuation from verified facts only: the exact-local
 * continuation requires a valid target identity, matching local repository
 * identity (case-insensitive), exact local/REST head equality, and coherent
 * nullable fork metadata with a non-deleted head repository. Anything else —
 * a foreign-repository PR, a dirty mismatched HEAD, a deleted fork, or
 * incoherent metadata — selects the remote-only continuation. */
export function selectZooPrEvidenceMode(
  input: ZooPrContinuationInput,
): ZooPrEvidenceMode {
  const exactLocal = input.targetIdentityValid &&
    input.localRepositoryMatchesApiBaseRepo &&
    input.localHeadEqualsRestHead &&
    input.forkMetadataCoherent &&
    !input.headRepositoryDeleted;
  return exactLocal ? "pr-exact-local" : "pr-remote-only";
}

/** The shared gate always runs first, unchanged, for every PR target. */
export function zooPrSharedGatePlan(): ZooEvidencePlan {
  return ZOO_PR_SHARED_GATE_PLAN;
}

/** Selects the concrete PR continuation plan for the verified match state;
 * the shared gate plan is selected by `zooPrSharedGatePlan` and always
 * executes first. A deleted fork (null head repository identity) forces the
 * remote-only continuation exactly like `selectZooPrEvidenceMode`. */
export function selectZooPrContinuationPlan(
  input: ZooPrContinuationInput,
): ZooEvidencePlan {
  return selectZooPrEvidenceMode(input) === "pr-exact-local"
    ? ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN
    : ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN;
}

// ---------------------------------------------------------------------------
// PR REST metadata: parsing, target validation, and evidence classification
// ---------------------------------------------------------------------------

/** The parsed, validated projection of one PR REST metadata request. The five
 * mandatory facts (number, canonical URL, base repository identity, base
 * SHA, head SHA) are required; the head repository identity and the derived
 * cross-repository flag are legitimately nullable (deleted fork) — and must
 * be null together, or both present and mutually consistent. */
export interface ZooPrRestMetadata {
  number: number;
  url: string;
  baseRepo: string;
  baseSha: string;
  headSha: string;
  headRepo: string | null;
  crossRepository: boolean | null;
}

/** Why PR metadata evidence is not trustworthy. `unavailable`: the REST
 * request itself failed (network, auth, nonexistent PR). `incompatible`: the
 * request answered but the mandatory facts are absent/invalid, the returned
 * repo/number/URL do not match the normalized target, or the nullable fork
 * metadata is malformed/inconsistent. Both are metadata-evidence failures —
 * never a CI failure. */
export type ZooPrMetadataEvidenceState =
  | "current"
  | "unavailable"
  | "incompatible";

const ZOO_SHA_40_RE = /^[0-9a-f]{40}$/i;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** Whether the nullable fork metadata is coherent: head_repo and cross_repo
 * must be null together (deleted fork); for a non-null head_repo, cross_repo
 * must be a Boolean equal to the case-insensitive comparison of the head
 * repo versus the base repo. Incoherent combinations are incompatible
 * metadata. */
export function zooForkMetadataIsCoherent(input: {
  headRepo: string | null;
  crossRepository: boolean | null;
  baseRepo: string;
}): boolean {
  if ((input.headRepo === null) !== (input.crossRepository === null)) {
    return false;
  }
  if (input.headRepo !== null && input.crossRepository !== null) {
    return input.crossRepository ===
      !zooSlugEquals(input.headRepo, input.baseRepo);
  }
  return true;
}

/** Parses the jq projection output of one PR REST metadata request. Returns
 * null when any mandatory field is absent or malformed, or when the nullable
 * fork metadata is inconsistent (null/not-null mismatched pairs, a non-null
 * head_repo with a non-Boolean cross_repo, or a cross_repo flag that
 * contradicts the case-insensitive slug comparison); the nullable fields
 * stay nullable. A null result never fails silently: callers classify the
 * evidence as unavailable/incompatible and the verdict is INCONCLUSIVE. */
export function parseZooPrRestMetadata(
  raw: unknown,
): ZooPrRestMetadata | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const metadataNumber = record.number;
  if (
    typeof metadataNumber !== "number" || !Number.isInteger(metadataNumber) ||
    metadataNumber <= 0
  ) {
    return null;
  }
  if (
    !isNonEmptyString(record.url) ||
    !record.url.startsWith("https://github.com/")
  ) {
    return null;
  }
  if (!isNonEmptyString(record.base_repo)) return null;
  if (
    !isNonEmptyString(record.base_sha) || !ZOO_SHA_40_RE.test(record.base_sha)
  ) {
    return null;
  }
  if (
    !isNonEmptyString(record.head_sha) || !ZOO_SHA_40_RE.test(record.head_sha)
  ) {
    return null;
  }
  const headRepo = record.head_repo;
  if (headRepo !== null && !isNonEmptyString(headRepo)) return null;
  const crossRepo = record.cross_repo;
  if (crossRepo !== null && typeof crossRepo !== "boolean") return null;
  if (
    !zooForkMetadataIsCoherent({
      headRepo,
      crossRepository: crossRepo,
      baseRepo: record.base_repo,
    })
  ) {
    return null;
  }
  return {
    number: metadataNumber,
    url: record.url,
    baseRepo: record.base_repo,
    baseSha: record.base_sha,
    headSha: record.head_sha,
    headRepo,
    crossRepository: crossRepo,
  };
}

/** Validates parsed metadata against the normalized target before anything
 * returned is trusted: same base repository slug (case-insensitive
 * comparison), same PR number (exact), and the canonical URL of exactly that
 * PR (owner/repo case-insensitive, number exact). After validation the
 * API-returned canonical URL is preserved as the reporting identity. */
export function validateZooPrRestMetadataTarget(
  metadata: ZooPrRestMetadata,
  target: { owner: string; repo: string; number: string },
): "ok" | "target-mismatch" {
  return zooSlugEquals(metadata.baseRepo, `${target.owner}/${target.repo}`) &&
      metadata.number === Number(target.number) &&
      zooCanonicalPrUrlMatches(metadata.url, target)
    ? "ok"
    : "target-mismatch";
}

/** Classifies PR metadata evidence for the verdict: current only when the
 * request succeeded, every mandatory fact parsed (with coherent nullable
 * fork metadata), and the target matched. A failed request is unavailable;
 * an unusable, foreign, or internally inconsistent answer is incompatible.
 * There is no silent fallback in either case. */
export function classifyZooPrMetadataEvidence(input: {
  requestSucceeded: boolean;
  parsed: ZooPrRestMetadata | null;
  targetMatch: "ok" | "target-mismatch";
}): ZooPrMetadataEvidenceState {
  if (!input.requestSucceeded) return "unavailable";
  if (input.parsed === null || input.targetMatch !== "ok") {
    return "incompatible";
  }
  return "current";
}

/** Builds the continuation-selection input from validated gate facts. */
export function zooPrContinuationInputFromFacts(facts: {
  metadata: ZooPrRestMetadata;
  targetMatch: "ok" | "target-mismatch";
  localRepoNameWithOwner: string | null;
  localHeadSha: string | null;
}): ZooPrContinuationInput {
  return {
    targetIdentityValid: facts.targetMatch === "ok",
    localRepositoryMatchesApiBaseRepo: facts.localRepoNameWithOwner !== null &&
      zooSlugEquals(facts.localRepoNameWithOwner, facts.metadata.baseRepo),
    localHeadEqualsRestHead: facts.localHeadSha !== null &&
      facts.localHeadSha === facts.metadata.headSha,
    forkMetadataCoherent: zooForkMetadataIsCoherent({
      headRepo: facts.metadata.headRepo,
      crossRepository: facts.metadata.crossRepository,
      baseRepo: facts.metadata.baseRepo,
    }),
    headRepositoryDeleted: facts.metadata.headRepo === null,
  };
}

// ---------------------------------------------------------------------------
// Required-check evidence: portable `gh pr checks --required` TSV parsing
// ---------------------------------------------------------------------------

/** The check states `gh pr checks` (host gh 2.45.0) emits in its TSV
 * output. Only the literal `fail` state is a failure; `pass`, `skipping`,
 * and `pending` never fail a review. */
export const ZOO_REQUIRED_CHECK_KNOWN_STATES = [
  "pass",
  "fail",
  "skipping",
  "pending",
] as const;

/** One parsed required-check line of `gh pr checks <number> --repo
 * <owner>/<repo> --required`. */
export interface ZooRequiredCheckLine {
  name: string;
  /** Normalized (trimmed, lowercased) state; one of
   * `ZOO_REQUIRED_CHECK_KNOWN_STATES` when the CLI output is as documented. */
  state: string;
  elapsed: string;
  url: string | null;
  remark: string | null;
}

/** Parses the documented TSV output of `gh pr checks --required` on gh
 * 2.45.0: `name\tstate\telapsed\turl[\tremark]` per line. The check name may
 * contain spaces; fields are tab-delimited; the URL may be empty (a
 * non-Actions check) and the remark column is optional/trailing. Returns
 * null when a non-empty line has fewer than four fields (undocumented shape)
 * so callers fail closed instead of guessing. */
export function parseZooRequiredChecksOutput(
  output: string,
): ZooRequiredCheckLine[] | null {
  const lines: ZooRequiredCheckLine[] = [];
  for (const rawLine of output.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (line.trim().length === 0) continue;
    const fields = line.split("\t");
    if (fields.length < 4) return null;
    lines.push({
      name: fields[0].trim(),
      state: fields[1].trim().toLowerCase(),
      elapsed: fields[2].trim(),
      url: fields[3].trim().length > 0 ? fields[3].trim() : null,
      remark: fields.length > 4 && fields[4].trim().length > 0
        ? fields[4].trim()
        : null,
    });
  }
  return lines;
}

/** Whether any parsed required check is in the literal `fail` state. This is
 * the only required-check failure signal; `pass`, `skipping`, `pending`, and
 * any unrecognized state never fail a review. */
export function zooRequiredChecksIndicateFailure(
  checks: readonly ZooRequiredCheckLine[],
): boolean {
  return checks.some((check) => check.state === "fail");
}

// ---------------------------------------------------------------------------
// CodeRabbit (and equivalent bot) review-artifact provenance request
// ---------------------------------------------------------------------------

/** One parsed CodeRabbit (or equivalent bot) review-artifact provenance
 * entry. */
export interface ZooPrReviewProvenanceEntry {
  id: number;
  author: string | null;
  authorType: string | null;
  associatedSha: string | null;
  submittedAt: string | null;
  url: string | null;
}

/** Parses the jq projection of the bounded provenance request. Returns null
 * on any shape violation so callers fail closed; entries keep nullable
 * fields nullable (an artifact without an associated SHA is unattributed,
 * never assumed current). */
export function parseZooPrReviewProvenance(
  raw: unknown,
): ZooPrReviewProvenanceEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const entries: ZooPrReviewProvenanceEntry[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return null;
    const record = item as Record<string, unknown>;
    const id = record.id;
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) return null;
    const author = record.author;
    if (author !== null && !isNonEmptyString(author)) return null;
    const authorType = record.author_type;
    if (authorType !== null && !isNonEmptyString(authorType)) return null;
    const associatedSha = record.associated_sha;
    if (associatedSha !== null && !isNonEmptyString(associatedSha)) return null;
    const submittedAt = record.submitted_at;
    if (submittedAt !== null && !isNonEmptyString(submittedAt)) return null;
    const url = record.url;
    if (url !== null && !isNonEmptyString(url)) return null;
    entries.push({
      id,
      author,
      authorType,
      associatedSha,
      submittedAt,
      url,
    });
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Dirty-snapshot fingerprint spec (never `git diff HEAD` alone)
// ---------------------------------------------------------------------------

export const ZOO_DIRTY_FINGERPRINT_SPEC = {
  name: "zoo-dirty-fingerprint-v1",
  coverage: [
    "the exact bytes of `git status --porcelain=v1 --untracked-files=all`",
    "the committed patch bytes over the comparison base",
    "the staged patch bytes (`git diff --cached`, the stage boundary)",
    "the unstaged patch bytes (`git diff`)",
    "every relevant untracked file: path bytes + NUL + content digest, in sorted path order",
  ] as const,
  digest:
    "one deterministic read-only hashing capability applied consistently across the snapshot (for example `git hash-object --stdin`/`--stdin-paths`, `git patch-id --stable`, or `sha256sum`); the fingerprint is the algorithm name plus the ordered concatenation of the digests above",
  failClosed:
    "if any relevant untracked file cannot be read or hash-verified, the snapshot is unverifiable: record it and return INCONCLUSIVE instead of a fingerprint over partial coverage",
  insufficientAlone:
    "`git diff HEAD` is never sufficient: it omits committed base-to-HEAD changes, the staged/unstaged boundary distinction, and every untracked file",
} as const;

// ---------------------------------------------------------------------------
// Remote-artifact provenance (CodeRabbit and equivalent bots)
// ---------------------------------------------------------------------------

/** The verifiable provenance tuple every reused review artifact must carry. */
export const CODE_RABBIT_PROVENANCE_FIELDS = [
  "authenticated author/app identity",
  "artifact type and artifact ID",
  "artifact-associated head/commit SHA",
  "creation/update time",
  "artifact URL",
] as const;

export type ZooArtifactAttribution = "current" | "stale" | "unattributed";

/** Classifies a review artifact from its own provenance tuple, never from the
 * PR's current head: equal associated SHA → current; different associated
 * SHA → stale; missing commit association → unattributed regardless of the
 * current PR head. */
export function classifyZooArtifactAttribution(input: {
  artifactHeadSha: string | null;
  snapshotHeadSha: string;
}): ZooArtifactAttribution {
  if (
    input.artifactHeadSha === null || input.artifactHeadSha.length === 0 ||
    input.snapshotHeadSha.length === 0
  ) {
    return "unattributed";
  }
  return input.artifactHeadSha === input.snapshotHeadSha ? "current" : "stale";
}

// ---------------------------------------------------------------------------
// CI ownership: discovered per repository, never a universal list
// ---------------------------------------------------------------------------

export const ZOO_CI_OWNERSHIP_POLICY = {
  discovery:
    "Before classifying any check as CI-owned, discover the repository's actual CI and path-routing configuration from its own files (for example .github/workflows, other CI configuration, path filters) and, for PRs, the checks actually reported for the snapshot SHA.",
  reuse:
    "Only checks observed successful and bound to the exact snapshot SHA may be reused as current evidence.",
  gaps:
    "Gates absent from the discovered configuration, or present but unverified for this snapshot, are coverage gaps — never silently owned by CI.",
  noUniversalList:
    "There is no universal fixed list of CI-owned checks; ownership is per-repository, discovered evidence.",
} as const;

// ---------------------------------------------------------------------------
// Verdict decision (exact five verdicts, strict pass semantics)
// ---------------------------------------------------------------------------

export const ZOO_REVIEW_VERDICTS = [
  "REVIEW-ONLY PASS",
  "VALIDATED PASS",
  "FAIL",
  "INCONCLUSIVE",
  "ESCALATE",
] as const;

export type ZooReviewVerdict = (typeof ZOO_REVIEW_VERDICTS)[number];

export interface ZooVerdictDecisionInput {
  /** Concrete actionable findings produced by the semantic review. */
  actionableFindings: number;
  /** Material coverage gaps (unreviewable behavior, unverified gates). */
  materialCoverageGaps: number;
  validationRan: boolean;
  /** False while `validationRan` is true means the single targeted
   * validation failed deterministically: the verdict is FAIL. */
  validationPassed: boolean;
  /** The local snapshot and collected evidence support a decision at all
   * (verifiable fingerprint, hash-verified untracked set, diff evidence). */
  evidenceSupportsDecision: boolean;
  /** Risk-based escalation criteria are met (judgment insufficient). */
  materialUncertainty: boolean;
  /** An explicit current required-check failure observed for the captured
   * exact snapshot SHA: parsed `fail` state from `pr-required-checks` under
   * the exact-head gate (rollup headRefOid equal to the REST head SHA),
   * with requiredness proven server-side by `--required`. Cancelled,
   * skipped, neutral, superseded, non-required, and rollup-only signals
   * never set this. */
  requiredCheckFailedAtSnapshotSha?: boolean;
  /** Mandatory PR metadata evidence was unavailable or incompatible (REST
   * request failed, mandatory facts absent/invalid, incoherent nullable fork
   * metadata, target mismatch). Branch-mode reviews never set it. It yields
   * INCONCLUSIVE — never a CI failure and never silently substituted. */
  metadataEvidenceUnavailable?: boolean;
}

/** Decides the single review verdict. Precedence: evidence sufficiency
 * (including unusable PR metadata evidence → INCONCLUSIVE), then a
 * deterministic targeted-validation failure → FAIL, then escalation, then
 * findings/gaps, then an explicit current required-check failure tied to the
 * captured exact SHA → FAIL, then pass. A pass requires zero actionable
 * findings and no material coverage gaps; a successful validation never
 * overrides semantic findings; cancelled/skipped/neutral/superseded,
 * non-required checks, and aggregate rollup state alone never auto-fail. */
export function decideZooReviewVerdict(
  input: ZooVerdictDecisionInput,
): ZooReviewVerdict {
  if (!input.evidenceSupportsDecision) return "INCONCLUSIVE";
  if (input.validationRan && !input.validationPassed) return "FAIL";
  if (input.metadataEvidenceUnavailable) return "INCONCLUSIVE";
  if (input.materialUncertainty) return "ESCALATE";
  if (input.actionableFindings > 0 || input.materialCoverageGaps > 0) {
    return "FAIL";
  }
  if (input.requiredCheckFailedAtSnapshotSha) return "FAIL";
  if (input.validationRan && input.validationPassed) return "VALIDATED PASS";
  return "REVIEW-ONLY PASS";
}

// ---------------------------------------------------------------------------
// Rendering (plan objects render into the workflow's instructions)
// ---------------------------------------------------------------------------

/** POSIX single-quotes one shell argument, deterministically: an embedded
 * single quote is spelled `'\''`, so every argument — including the jq
 * projection with its spaces and braces — always arrives as exactly one
 * shell word. */
export function shellQuoteZooArgument(argument: string): string {
  return `'${argument.replaceAll("'", () => `'\\''`)}'`;
}

/** Renders an enumerated, allowlisted evidence plan: numbered items with the
 * exact command (every argument POSIX single-quoted by
 * `shellQuoteZooArgument`, so the jq projection renders as one argument),
 * purpose, captured data, unit cost, and — for optional items — an explicit
 * optional marker. */
export function renderZooEvidencePlan(plan: ZooEvidencePlan): string {
  return plan.items.map((item, index) => {
    const command = `${item.program} ${
      item.args.map(shellQuoteZooArgument).join(" ")
    }`;
    const condition = item.condition ? ` Only: ${item.condition}.` : "";
    const optional = item.optional === true ? " Optional item." : "";
    return `${
      index + 1
    }. \`<id=${item.id}>\` \`${command}\` — ${item.purpose} Captures: ${
      item.captures.join("; ")
    }.${optional} Budget: ${item.unitCost} unit(s).${condition}`;
  }).join("\n");
}

/** Renders the budget line for a plan. */
export function renderZooEvidenceBudget(plan: ZooEvidencePlan): string {
  return `Planned evidence units: ${
    zooEvidencePlanUnits(plan)
  } of at most ${MAX_ZOO_REVIEW_EVIDENCE_UNITS} (one unit = one executed program, API request, or pipeline stage that executes a program).`;
}
