/**
 * Structured, testable policy objects for the lightweight Zoo Code
 * single-parent review workflow rendered by `prompts/zoo_code_review.ts`.
 * The triggered prompt-change checklist and evidence rules near the end are
 * narrowly shared data rendered by both this workflow and the parallel
 * workflow in `prompts/parallel_code_review.ts`.
 *
 * Everything the lightweight workflow claims about evidence collection,
 * budget partitioning, dirty-snapshot fingerprinting, remote-artifact
 * provenance, CI evidence synthesis (mutation and lifecycle/model-check
 * classifications), conditional runtime introspection, CI ownership, and
 * verdict selection is defined here as data and rendered into the workflow,
 * so the instruction text and the enforcement helpers cannot drift apart.
 * Pure constants and pure functions only: no I/O, no state, no delegation.
 */

// ---------------------------------------------------------------------------
// Budget policy (per executed program/API request, never per shell wrapper)
// ---------------------------------------------------------------------------

/** Evidence-unit partition for the lightweight workflow. This is the single
 * authoritative budget table: it covers the enumerated snapshot plan, CI
 * synthesis, conditional runtime introspection, and the targeted validation.
 * The one conditional protective-history query has no reservation of its
 * own: it shares the snapshot reservation and may spend only a snapshot unit
 * left unspent by the executed snapshot plan; when none remains it is
 * reported unavailable due to the exhausted reservation. The pre-enumerated
 * snapshot plan never consumes the whole budget: fixed reservations keep
 * room for the other phases, so CI evidence collection cannot be starved by
 * snapshot collection. Reservations are per phase, not cumulative discounts:
 * unspent units do not transfer between reservations, and a phase that needs
 * more than its reservation records a gap instead of borrowing. */
export const ZOO_EVIDENCE_BUDGET_PARTITION = {
  /** Enumerated snapshot plan (the largest plan is the PR exact-match plan).
   * The shared protective-history allowance comes out of this reservation:
   * the one conditional protective-history query (`git log -S`) runs only
   * while at least one reserved snapshot unit remains unspent. */
  snapshot: 10,
  /** CI evidence synthesis: at most two API/program operations. */
  ciSynthesis: 2,
  /** Conditional read-only runtime introspection: one helper call. */
  runtimeIntrospection: 1,
  /** Optional targeted validation: one repository-native test target. */
  targetedValidation: 1,
} as const;

/** Hard ceiling on read-only evidence units for the lightweight workflow.
 * Equals the partition total; the largest enumerated snapshot plan fits
 * inside the snapshot reservation and the shared protective-history query
 * spends only a snapshot unit that plan leaves unspent, so snapshot and
 * history collection always leave the CI-synthesis, introspection, and
 * validation reservations intact. */
export const MAX_ZOO_REVIEW_EVIDENCE_UNITS =
  ZOO_EVIDENCE_BUDGET_PARTITION.snapshot +
  ZOO_EVIDENCE_BUDGET_PARTITION.ciSynthesis +
  ZOO_EVIDENCE_BUDGET_PARTITION.runtimeIntrospection +
  ZOO_EVIDENCE_BUDGET_PARTITION.targetedValidation;

/** At most one dynamic validation target is ever executed. */
export const MAX_ZOO_REVIEW_VALIDATION_TARGETS = 1;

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
}

export interface ZooEvidencePlan {
  mode:
    | "branch"
    | "pr-exact-match"
    | "pr-remote-only"
    | "protective-history"
    | "ci-synthesis";
  items: readonly ZooEvidenceItem[];
  /** Upper bound on units actually executed. Set when plan items are
   * mutually exclusive by their conditions; defaults to the summed unit
   * cost. */
  executedUnitCeiling?: number;
}

/** Total budget units a plan consumes when executed as enumerated. */
export function zooEvidencePlanUnits(plan: ZooEvidencePlan): number {
  return plan.items.reduce((sum, item) => sum + item.unitCost, 0);
}

/** Upper bound on units a plan can actually execute, honoring mutual
 * exclusions declared by `executedUnitCeiling`. */
export function zooPlanExecutedUnits(plan: ZooEvidencePlan): number {
  return plan.executedUnitCeiling ?? zooEvidencePlanUnits(plan);
}

/** A plan is budget-coherent only when its enumerated units fit the ceiling. */
export function zooPlanIsWithinBudget(plan: ZooEvidencePlan): boolean {
  return zooEvidencePlanUnits(plan) <= MAX_ZOO_REVIEW_EVIDENCE_UNITS;
}

/** Reserved snapshot units the executed snapshot plan leaves for the shared
 * conditional protective-history query; that query may run only while at
 * least one remains. */
export function zooSnapshotUnitsRemainingForProtectiveHistory(
  plan: ZooEvidencePlan,
): number {
  return ZOO_EVIDENCE_BUDGET_PARTITION.snapshot -
    zooPlanExecutedUnits(plan);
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
      id: "branch-patch-hashes",
      purpose:
        "Digest the captured committed, staged, and unstaged patch bytes, fed in that fixed order separated by a fixed one-byte marker, for the dirty fingerprint.",
      program: "git",
      args: ["hash-object", "--stdin"],
      captures: [
        "digest of the ordered committed, staged, and unstaged patch bytes",
      ],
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
// PR evidence plans: identity + base/head SHAs + exact-match or remote-only
// ---------------------------------------------------------------------------

/** PR targets, exact-match path: the local repository identity and HEAD match
 * the PR repository and head SHA, so local files may be used as evidence. */
/** jq projection for the portable REST PR metadata request. */
export const ZOO_PR_REST_METADATA_JQ =
  "{number: .number, url: .html_url, baseRepo: .base.repo.full_name, baseRef: .base.ref, baseSha: .base.sha, headSha: .head.sha, headRepo: .head.repo.full_name}";

/** Exact argument vector of the portable REST PR metadata request. The
 * endpoint placeholder is substituted with the verified owner/repo/number. */
export const ZOO_PR_REST_METADATA_ARGS = [
  "api",
  "--hostname",
  "github.com",
  "repos/<owner>/<repo>/pulls/<number>",
  "--jq",
  ZOO_PR_REST_METADATA_JQ,
] as const;

const PR_METADATA_EVIDENCE: ZooEvidenceItem = {
  id: "pr-view",
  purpose: "Resolve PR metadata through the read-only GitHub REST API.",
  program: "gh",
  args: ZOO_PR_REST_METADATA_ARGS,
  captures: [
    "PR base repository and ref",
    "PR base SHA (baseSha)",
    "PR head SHA (headSha)",
    "PR head repository identity",
    "PR number and URL",
  ],
  unitCost: 1,
};

export const ZOO_PR_EXACT_MATCH_EVIDENCE_PLAN: ZooEvidencePlan = {
  mode: "pr-exact-match",
  items: [
    PR_METADATA_EVIDENCE,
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
      id: "pr-status",
      purpose:
        "Capture porcelain status metadata and the complete untracked inventory of the matched local snapshot.",
      program: "git",
      args: ["status", "--porcelain=v1", "--untracked-files=all"],
      captures: ["porcelain status metadata", "per-file untracked inventory"],
      unitCost: 1,
    },
    {
      id: "pr-merge-base",
      purpose: "Compute the merge base from the two exact PR SHAs.",
      program: "git",
      args: ["merge-base", "<base-sha>", "<head-sha>"],
      captures: ["verified PR merge-base SHA"],
      unitCost: 1,
      condition:
        "after repository, local HEAD, and clean-worktree verification succeeds",
    },
    {
      id: "pr-diff",
      purpose:
        "Capture the committed diff from the verified merge base to the verified PR head, including deleted-file preimages as patch text.",
      program: "git",
      args: [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "<merge-base>..<head-sha>",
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
  ],
};

/** PR targets, mismatch/foreign-repository path: the local workspace does not
 * exactly match the PR repository/head, so local code must not be reviewed.
 * Exactly one bounded read-only remote operation retrieves the complete
 * changed-file patch (with deleted preimages) and serves as the file-content
 * substitute; content not recoverable from it is a coverage gap and, if it
 * cannot support the semantic review, the verdict is INCONCLUSIVE. */
export const ZOO_PR_REMOTE_ONLY_EVIDENCE_PLAN: ZooEvidencePlan = {
  mode: "pr-remote-only",
  items: [
    { ...PR_METADATA_EVIDENCE, id: "pr-remote-view" },
    {
      id: "pr-remote-repo-identity",
      purpose:
        "Resolve the authenticated repository identity so the mismatch with the PR repository is documented, not assumed.",
      program: "gh",
      args: ["repo", "view", "--json", "nameWithOwner"],
      captures: ["authenticated local repository identity (nameWithOwner)"],
      unitCost: 1,
    },
    {
      id: "pr-remote-local-head",
      purpose: "Account for the local HEAD obtained before switching plans.",
      program: "git",
      args: ["rev-parse", "HEAD"],
      captures: ["local HEAD SHA"],
      unitCost: 1,
      condition: "reuse the result if already collected; otherwise skip",
    },
    {
      id: "pr-remote-local-status",
      purpose: "Account for local status captured before switching plans.",
      program: "git",
      args: ["status", "--porcelain=v1", "--untracked-files=all"],
      captures: ["local-only status inventory"],
      unitCost: 1,
      condition: "reuse the result if already collected; otherwise skip",
    },
    {
      id: "pr-remote-local-merge-base-attempt",
      purpose:
        "Account for a local merge-base attempt that caused the plan switch.",
      program: "git",
      args: ["merge-base", "<base-sha>", "<head-sha>"],
      captures: ["failed local verification, when attempted"],
      unitCost: 1,
      condition: "count an already executed attempt only; never rerun it",
    },
    {
      id: "pr-remote-merge-base",
      purpose:
        "Verify the merge base for the exact PR base and head SHAs via GitHub.",
      program: "gh",
      args: [
        "api",
        "--hostname",
        "github.com",
        "repos/<owner>/<repo>/compare/<base-sha>...<head-sha>",
        "--jq",
        ".merge_base_commit.sha",
      ],
      captures: ["verified PR merge-base SHA"],
      unitCost: 1,
    },
    {
      id: "pr-remote-diff",
      purpose:
        "Retrieve the complete PR patch in the single bounded remote evidence operation; it substitutes for local file contents.",
      program: "gh",
      args: [
        "api",
        "--hostname",
        "github.com",
        "repos/<owner>/<repo>/compare/<merge-base>...<head-sha>",
        "-H",
        "Accept: application/vnd.github.diff",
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

/** The one conditional protective-history query. It has no reservation of
 * its own: it shares the snapshot reservation and may run only while the
 * executed snapshot plan left at least one reserved snapshot unit. It
 * locates the commit that added a removed or weakened protective guard so
 * the removal is judged against the adding commit's stated rationale, never
 * guessed. At most one query runs per review; when no snapshot unit remains
 * the inspection is explicitly unavailable due to the exhausted reservation,
 * recorded as a gap, and a safety-relevant removal escalates instead of
 * borrowing a unit. */
export const ZOO_PROTECTIVE_HISTORY_PLAN: ZooEvidencePlan = {
  mode: "protective-history",
  items: [
    {
      id: "protective-history",
      purpose:
        "Locate the commit that added the removed or weakened protective guard and read its message before judging the removal.",
      program: "git",
      args: [
        "log",
        "-S",
        "<removed-or-weakened-snippet>",
        "--oneline",
        "--",
        "<file>",
      ],
      captures: [
        "adding commit hash and subject line",
        "adding commit message rationale when present",
      ],
      unitCost: 1,
      condition:
        "only when the diff removes or weakens a protective guard (validation, auth/authz, rate limit, retry/backoff, recovery, lifecycle authorization, terminal-state guard); runs at most once per review and only while the executed snapshot plan left at least one reserved snapshot unit in the shared reservation; when no snapshot unit remains the query is unavailable due to the exhausted snapshot reservation: record the inspection as a gap and escalate when the removal looks safety-relevant",
    },
  ],
};

// ---------------------------------------------------------------------------
// CI evidence synthesis plan: inspect summaries/warnings, then bounded detail
// ---------------------------------------------------------------------------

/** CI evidence synthesis for the exact snapshot. Items 1 and 2 are mutually
 * exclusive by target kind, so at most two operations execute, exactly the
 * reserved `ciSynthesis` partition. */
export const ZOO_CI_SYNTHESIS_PLAN: ZooEvidencePlan = {
  mode: "ci-synthesis",
  executedUnitCeiling: 2,
  items: [
    {
      id: "ci-checks-pr",
      purpose:
        "Inspect the PR's check rollup bound to the exact head SHA: names, states, buckets, conclusions, completion times, warnings, advisory summaries, and incomplete runs — the conclusions alone are never the evidence.",
      program: "gh",
      args: [
        "pr",
        "view",
        "<number>",
        "--repo",
        "<owner>/<repo>",
        "--json",
        "headRefOid,statusCheckRollup",
      ],
      captures: [
        "exact-head gate SHA (headRefOid)",
        "per-check name, state, bucket, conclusion, and completion time",
        "warnings, advisory summaries, and incomplete runs surfaced by checks",
      ],
      unitCost: 1,
      condition:
        "the target is a PR and the exact-SHA gate passed; a failed gate makes this stale evidence, never a pass",
    },
    {
      id: "ci-checks-branch",
      purpose:
        "Inspect the branch's recent workflow runs for the exact HEAD SHA: statuses, conclusions, warnings, advisory summaries, and incomplete runs.",
      program: "gh",
      args: [
        "run",
        "list",
        "--branch",
        "<branch>",
        "--limit",
        "10",
        "--json",
        "headSha,name,status,conclusion,createdAt,url",
      ],
      captures: [
        "per-run name, status, conclusion, head SHA, and URL",
        "warnings, advisory summaries, and incomplete runs for the exact HEAD",
      ],
      unitCost: 1,
      condition:
        "the target is a branch/ref and remote CI evidence is reachable; offline is recorded unavailable, never failed",
    },
    {
      id: "ci-artifact-detail",
      purpose:
        "One bounded detail request for the snapshot's run: mutation warnings/artifacts or lifecycle/model-check summaries, scoped to changed packages and lines, with relevant mutant detail capped and the remaining count summarized. When no mutation or lifecycle evidence exists but bot-review provenance does, this same request may fetch the review provenance instead.",
      program: "gh",
      args: ["api", "<one-discovered-summary-or-artifact-endpoint>"],
      captures: [
        "mutation classifications (killed, timeout, survived, no-coverage, ignored counts)",
        "lifecycle/model-check witness classifications with stated bounds",
        "remaining unexamined mutant or artifact count when capped",
      ],
      unitCost: 1,
      condition:
        "only when the summary inspection shows a relevant gap, truncation, or incomplete evidence, or when bot-review provenance is needed; the endpoint comes from the discovered CI configuration, never guessed",
    },
  ],
};

/** Snapshot plans that establish the reviewed snapshot. */
export const ZOO_REVIEW_EVIDENCE_PLANS: readonly ZooEvidencePlan[] = [
  ZOO_BRANCH_EVIDENCE_PLAN,
  ZOO_PR_EXACT_MATCH_EVIDENCE_PLAN,
  ZOO_PR_REMOTE_ONLY_EVIDENCE_PLAN,
];

/** Every enumerated plan including the protective-history query and CI
 * synthesis; compound-operator and uniqueness checks cover all of them. */
export const ZOO_REVIEW_ALL_EVIDENCE_PLANS: readonly ZooEvidencePlan[] = [
  ...ZOO_REVIEW_EVIDENCE_PLANS,
  ZOO_PROTECTIVE_HISTORY_PLAN,
  ZOO_CI_SYNTHESIS_PLAN,
];

export type ZooPrEvidenceMode = "pr-exact-match" | "pr-remote-only";

/** Selects the PR evidence mode from verified facts only: the local
 * repository identity must match the PR repository AND the local HEAD must
 * equal the PR head SHA. Anything else — including a foreign-repository PR —
 * selects the remote-only plan. */
export function selectZooPrEvidenceMode(input: {
  localRepositoryMatchesPr: boolean;
  localHeadMatchesPrHead: boolean;
}): ZooPrEvidenceMode {
  return input.localRepositoryMatchesPr && input.localHeadMatchesPrHead
    ? "pr-exact-match"
    : "pr-remote-only";
}

/** Selects the concrete PR evidence plan for the verified match state. */
export function selectZooPrEvidencePlan(input: {
  localRepositoryMatchesPr: boolean;
  localHeadMatchesPrHead: boolean;
}): ZooEvidencePlan {
  return selectZooPrEvidenceMode(input) === "pr-exact-match"
    ? ZOO_PR_EXACT_MATCH_EVIDENCE_PLAN
    : ZOO_PR_REMOTE_ONLY_EVIDENCE_PLAN;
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

export interface ZooPrRestMetadata {
  number: number;
  url: string;
  baseRepo: string;
  baseSha: string;
  headSha: string;
  crossRepository: boolean;
  headRepo: string;
}

/** Parses the REST metadata projection. Cross-repository status is derived
 * case-insensitively from the base and head repository slugs. Returns null
 * when the projection shape is incomplete. */
export function parseZooPrRestMetadata(
  payload: unknown,
): ZooPrRestMetadata | null {
  if (
    typeof payload !== "object" || payload === null || Array.isArray(payload)
  ) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const stringField = (value: unknown): string | null =>
    typeof value === "string" && value.length > 0 ? value : null;
  const number = record.number;
  const url = stringField(record.url);
  const baseRepo = stringField(record.baseRepo);
  const baseSha = stringField(record.baseSha);
  const headSha = stringField(record.headSha);
  const headRepo = stringField(record.headRepo);
  if (
    typeof number !== "number" || !Number.isSafeInteger(number) ||
    url === null || baseRepo === null || baseSha === null ||
    headSha === null || headRepo === null
  ) {
    return null;
  }
  return {
    number,
    url,
    baseRepo,
    baseSha,
    headSha,
    headRepo,
    crossRepository: baseRepo.toLowerCase() !== headRepo.toLowerCase(),
  };
}

/** Validates the parsed REST metadata against the requested target.
 * Owner/repo slugs compare case-insensitively; the PR number is exact. */
export function validateZooPrRestMetadataTarget(
  metadata: ZooPrRestMetadata,
  target: { owner: string; repo: string; number: string },
): "ok" | "target-mismatch" {
  const expectedNumber = Number(target.number);
  const numberMatches = Number.isSafeInteger(expectedNumber) &&
    metadata.number === expectedNumber;
  const slugMatches = metadata.baseRepo.toLowerCase() ===
      `${target.owner}/${target.repo}`.toLowerCase() ||
    metadata.url.toLowerCase() ===
      `https://github.com/${target.owner}/${target.repo}/pull/${
        Number.isSafeInteger(expectedNumber) ? expectedNumber : target.number
      }`.toLowerCase();
  return numberMatches && slugMatches ? "ok" : "target-mismatch";
}

/** Documented `gh pr checks` TSV states (state names are gh's uppercase
 * mapping of the check-run states). */
export const ZOO_REQUIRED_CHECK_KNOWN_STATES = [
  "PASS",
  "FAIL",
  "SKIPPING",
  "PENDING",
  "NEUTRAL",
] as const;

export interface ZooRequiredCheck {
  name: string;
  state: (typeof ZOO_REQUIRED_CHECK_KNOWN_STATES)[number];
}

/** Parses the documented `gh pr checks --required` TSV shape: one check per
 * non-empty line; the first column is the check name and exactly one column
 * carries a documented state. Any shape violation rejects the whole output. */
export function parseZooRequiredChecksOutput(
  output: string,
): ZooRequiredCheck[] | null {
  if (output.trim().length === 0) return null;
  const checks: ZooRequiredCheck[] = [];
  for (const line of output.split("\n")) {
    if (line.trim().length === 0) continue;
    const columns = line.split("\t").map((column) => column.trim());
    if (columns.length < 4 || columns[0].length === 0) return null;
    const state = columns.slice(1).find((column) =>
      (ZOO_REQUIRED_CHECK_KNOWN_STATES as readonly string[]).includes(column)
    );
    if (state === undefined) return null;
    checks.push({
      name: columns[0],
      state: state as ZooRequiredCheck["state"],
    });
  }
  return checks.length > 0 ? checks : null;
}

/** jq projection for the bounded review-provenance request: the five
 * verifiable provenance fields plus the associated SHA, per review artifact. */
export const ZOO_PR_REVIEW_PROVENANCE_JQ =
  "[.[] | {author: .user.login, authorType: .user.type, id: .id, url: .html_url, submittedAt: .submitted_at, associatedSha: .commit_id}]";

/** Exact argument vector of the bounded review-provenance request. The
 * endpoint placeholder is substituted with the verified owner/repo/number. */
export const ZOO_PR_REVIEW_PROVENANCE_ARGS = [
  "api",
  "--hostname",
  "github.com",
  "repos/<owner>/<repo>/pulls/<number>/reviews",
  "--jq",
  ZOO_PR_REVIEW_PROVENANCE_JQ,
] as const;

export interface ZooPrReviewProvenanceEntry {
  author: string | null;
  authorType: string | null;
  id: number | null;
  url: string | null;
  submittedAt: string | null;
  associatedSha: string | null;
}

/** Parses the provenance projection. Fields keep their absence as null so
 * attribution classification can treat them as unattributed. Returns null
 * when the projection shape is not an array of objects. */
export function parseZooPrReviewProvenance(
  payload: unknown,
): ZooPrReviewProvenanceEntry[] | null {
  if (!Array.isArray(payload)) return null;
  const entries: ZooPrReviewProvenanceEntry[] = [];
  for (const item of payload) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return null;
    }
    const record = item as Record<string, unknown>;
    const stringField = (value: unknown): string | null =>
      typeof value === "string" ? value : null;
    entries.push({
      author: stringField(record.author),
      authorType: stringField(record.authorType),
      id: typeof record.id === "number" ? record.id : null,
      url: stringField(record.url),
      submittedAt: stringField(record.submittedAt),
      associatedSha: stringField(record.associatedSha),
    });
  }
  return entries;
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
// CI synthesis policy: inspect and synthesize, never just the conclusion
// ---------------------------------------------------------------------------

export const ZOO_CI_SYNTHESIS_POLICY = {
  inspectFirst:
    "Inspect the run summary and warnings bound to the exact snapshot before any conclusion; final conclusions alone are never the evidence.",
  /** Classes a green exact-SHA conclusion can never erase. */
  greenCannotErase: [
    "warnings",
    "advisory summaries",
    "incomplete runs",
    "mutation survivors",
    "no-coverage mutants",
    "timeout concentration",
    "ignored exclusions",
    "bounded-model limitations",
  ] as const,
  boundedDetail:
    "Fetch bounded artifact detail only for a relevant gap, truncation, or incomplete evidence; scope it to the changed packages and lines; cap the relevant mutant detail shown and summarize the remaining count.",
  unavailable:
    "A missing artifact or summary is unavailable evidence, never an automatic code failure; an advisory incomplete run or generation failure is a coverage gap, never an automatic code failure.",
  reportRequirement:
    "Every lifecycle/model-check claim in the report must state its bounds and its production relationship.",
} as const;

// ---------------------------------------------------------------------------
// Mutation evidence synthesis (Stryker-class artifacts and summaries)
// ---------------------------------------------------------------------------

/** Grounded concentration thresholds for timeout mutants. Timeout evidence is
 * supporting only when isolated; concentrated timeouts are inconclusive. The
 * rate comparison applies only when the artifact reports enough data. */
export const ZOO_MUTATION_TIMEOUT_CONCENTRATION = {
  /** More than 10 timeouts is concentrated regardless of the total. */
  absoluteLimit: 10,
  /** More than this percent of reported mutants in timeout is concentrated. */
  rateLimitPercent: 15,
  /** The rate comparison needs at least this many reported mutants. */
  minDenominatorForRate: 20,
} as const;

export function zooMutationTimeoutIsConcentrated(input: {
  timeout: number;
  totalReported: number;
}): boolean {
  if (input.timeout > ZOO_MUTATION_TIMEOUT_CONCENTRATION.absoluteLimit) {
    return true;
  }
  if (
    input.totalReported <
      ZOO_MUTATION_TIMEOUT_CONCENTRATION.minDenominatorForRate
  ) {
    return false;
  }
  // Integer comparison so the boundary is exact: no float rounding can move
  // exactly 15 percent above the limit.
  return input.timeout * 100 >
    ZOO_MUTATION_TIMEOUT_CONCENTRATION.rateLimitPercent * input.totalReported;
}

export type ZooMutationClass =
  | "killed"
  | "timeout"
  | "survived"
  | "no-coverage"
  | "ignored"
  | "none";

export type ZooMutationDisposition =
  | "supporting"
  | "finding"
  | "coverage-finding"
  | "inconclusive"
  | "inspect-exclusion"
  | "neutral"
  | "unavailable";

export interface ZooMutationEvidenceSummary {
  /** False means the artifact or summary is missing: unavailable, never a
   * failure. */
  artifactAvailable: boolean;
  /** False means an advisory incomplete run or a generation failure: a
   * coverage gap, never an automatic code failure. */
  reportComplete: boolean;
  totalReported: number;
  killed: number;
  timeout: number;
  survived: number;
  /** Survivors relevant to changed behavior and not equivalent mutants. */
  survivedRelevantNotEquivalent: number;
  noCoverage: number;
  ignored: number;
}

export interface ZooMutationSynthesis {
  artifact: "available" | "unavailable";
  timeoutConcentrated: boolean;
  relevantSurvivors: number;
  perClass: Record<ZooMutationClass, ZooMutationDisposition>;
  coverageGaps: string[];
  actionableFindings: number;
  notes: string[];
}

/** Decision table: mutation classes to dispositions. Killed is supporting
 * only; isolated timeouts are supporting; concentrated timeouts are
 * inconclusive; relevant non-equivalent survivors are findings; no-coverage
 * mutants over changed executable behavior are coverage findings; ignored
 * mutants are never success and need their bounded exclusion reason; no
 * mutants is neutral; a missing artifact is unavailable, never a failure. */
export function synthesizeZooMutationEvidence(
  summary: ZooMutationEvidenceSummary,
): ZooMutationSynthesis {
  if (!summary.artifactAvailable) {
    return {
      artifact: "unavailable",
      timeoutConcentrated: false,
      relevantSurvivors: 0,
      perClass: {
        killed: "unavailable",
        timeout: "unavailable",
        survived: "unavailable",
        "no-coverage": "unavailable",
        ignored: "unavailable",
        none: "neutral",
      },
      coverageGaps: [],
      actionableFindings: 0,
      notes: [
        "mutation artifact or summary unavailable — recorded as unavailable, never a failure",
      ],
    };
  }
  const timeoutConcentrated = zooMutationTimeoutIsConcentrated({
    timeout: summary.timeout,
    totalReported: summary.totalReported,
  });
  const coverageGaps: string[] = [];
  if (!summary.reportComplete) {
    coverageGaps.push(
      "advisory incomplete run or generation failure — coverage gap, never an automatic code failure",
    );
  }
  if (summary.noCoverage > 0) {
    coverageGaps.push(
      `${summary.noCoverage} no-coverage mutant(s) over changed executable behavior — coverage finding`,
    );
  }
  const relevantSurvivors = Math.min(
    summary.survived,
    summary.survivedRelevantNotEquivalent,
  );
  const notes: string[] = [];
  if (summary.ignored > 0) {
    notes.push(
      `${summary.ignored} ignored mutant(s): inspect the bounded exclusion reason when relevant; never counted as success`,
    );
  }
  if (timeoutConcentrated) {
    notes.push(
      "timeout evidence is concentrated — inconclusive, not supporting",
    );
  } else if (summary.timeout > 0) {
    notes.push("isolated timeouts are supporting only");
  }
  if (summary.totalReported === 0) {
    notes.push("no mutants reported — neutral");
  }
  return {
    artifact: "available",
    timeoutConcentrated,
    relevantSurvivors,
    perClass: {
      killed: summary.killed > 0 ? "supporting" : "neutral",
      timeout: timeoutConcentrated
        ? "inconclusive"
        : summary.timeout > 0
        ? "supporting"
        : "neutral",
      survived: relevantSurvivors > 0 ? "finding" : "neutral",
      "no-coverage": summary.noCoverage > 0 ? "coverage-finding" : "neutral",
      ignored: summary.ignored > 0 ? "inspect-exclusion" : "neutral",
      none: "neutral",
    },
    coverageGaps,
    actionableFindings: relevantSurvivors,
    notes,
  };
}

// ---------------------------------------------------------------------------
// Lifecycle / model-check witness classification
// ---------------------------------------------------------------------------

export const ZOO_LIFECYCLE_WITNESS_CLASSES = [
  "production-backed-bounded",
  "abstract-bounded",
  "known-unsafe-witness",
  "proxy-partial",
  "planned-only",
  "type-static-convention",
] as const;

export type ZooLifecycleWitnessClass =
  (typeof ZOO_LIFECYCLE_WITNESS_CLASSES)[number];

export type ZooLifecycleDisposition =
  | "supporting"
  | "fail"
  | "escalate"
  | "coverage-gap"
  | "no-proof-claim";

export interface ZooLifecycleWitnessInput {
  previousClass: ZooLifecycleWitnessClass | null;
  currentClass: ZooLifecycleWitnessClass;
  newViolations: boolean;
  lostReachability: boolean;
  stateBudgetExhausted: boolean;
  reportStatesBoundsAndProductionRelationship: boolean;
}

export interface ZooLifecycleSynthesis {
  disposition: ZooLifecycleDisposition;
  forbidsProofClaim: boolean;
  reasons: string[];
}

/** Decision table: lifecycle/model-check witness classes. New violations,
 * changed witness classes, lost reachability, and state-budget exhaustion
 * cause FAIL or ESCALATE. An unchanged known-unsafe witness is not a new
 * finding but forbids a proof claim. A report that does not state its bounds
 * and production relationship is a coverage gap. */
export function classifyZooLifecycleWitness(
  input: ZooLifecycleWitnessInput,
): ZooLifecycleSynthesis {
  if (input.newViolations) {
    return {
      disposition: "fail",
      forbidsProofClaim: true,
      reasons: ["new violations in the model-check report"],
    };
  }
  if (input.lostReachability) {
    return {
      disposition: "escalate",
      forbidsProofClaim: true,
      reasons: ["reachability lost relative to the prior report"],
    };
  }
  if (input.stateBudgetExhausted) {
    return {
      disposition: "escalate",
      forbidsProofClaim: true,
      reasons: ["state-space budget exhausted before completion"],
    };
  }
  if (
    input.previousClass !== null && input.previousClass !== input.currentClass
  ) {
    return {
      disposition: "escalate",
      forbidsProofClaim: true,
      reasons: [
        `witness class changed from ${input.previousClass} to ${input.currentClass}`,
      ],
    };
  }
  if (!input.reportStatesBoundsAndProductionRelationship) {
    return {
      disposition: "coverage-gap",
      forbidsProofClaim: true,
      reasons: [
        "report does not state its bounds and production relationship",
      ],
    };
  }
  if (
    input.currentClass === "production-backed-bounded" ||
    input.currentClass === "abstract-bounded"
  ) {
    return { disposition: "supporting", forbidsProofClaim: false, reasons: [] };
  }
  if (input.currentClass === "known-unsafe-witness") {
    return {
      disposition: "no-proof-claim",
      forbidsProofClaim: true,
      reasons: [
        "unchanged known-unsafe witness: not a new finding, proof claim forbidden",
      ],
    };
  }
  return {
    disposition: "no-proof-claim",
    forbidsProofClaim: true,
    reasons: [`${input.currentClass} witness is context, never a proof claim`],
  };
}

// ---------------------------------------------------------------------------
// Runtime-state introspection policy (read-only Zoo Code / VS Code Server)
// ---------------------------------------------------------------------------

export const ZOO_RUNTIME_INSPECTION_POLICY = {
  toolName: "inspect_zoo_runtime_state",
  unitCost: 1,
  applicabilityTopics: [
    "Zoo or VS Code persistence",
    "task lifecycle",
    "global or workspace storage",
    "mode loading",
    "command discovery",
    "MCP settings",
    "extension activation",
    "recovery",
    "replay",
    "migration",
    "cleanup",
    "state reconciliation",
  ] as const,
  metadataOnly:
    "The helper returns metadata and classifications only, with reliability labels current, stale, ambiguous, or unavailable; it never reads or returns content from conversation histories, UI message logs, transcripts, message bodies, prompts, responses, tool arguments, terminal output, environment values, credentials, tokens, endpoint values, secret storage, databases, caches, VS Code History, or unrelated workspace storage.",
  fallback:
    "When the helper is unavailable, a very narrow prompt fallback may inspect metadata only (existence, size, modification time) under the same closed-world exclusions; prefer reporting unavailable over broad reads.",
  unavailableSemantics:
    "Unavailable runtime state never blocks PASS for unrelated changes; for applicable persistence-boundary changes it is a coverage gap only when no other evidence covers that boundary.",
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
  validationPassed: boolean;
  /** The local snapshot and collected evidence support a decision at all
   * (verifiable fingerprint, hash-verified untracked set, diff evidence). */
  evidenceSupportsDecision: boolean;
  /** Risk-based escalation criteria are met (judgment insufficient). */
  materialUncertainty: boolean;
  /** An explicit current required-check failure observed for the captured
   * exact snapshot SHA (requiredness established from the repository's own
   * discovered CI configuration or from check evidence that marks the check
   * required). Cancelled, skipped, neutral, pending, superseded,
   * non-required, and stale-SHA signals never set this. */
  requiredCheckFailedAtSnapshotSha?: boolean;
}

/** Decides the single review verdict. Precedence: evidence sufficiency,
 * then a deterministic targeted-validation failure, then escalation, then
 * findings/gaps, then an explicit current required-check failure tied to the
 * captured exact SHA, then pass. A pass requires zero actionable findings
 * and no material coverage gaps; a successful validation never overrides
 * semantic findings. */
export function decideZooReviewVerdict(
  input: ZooVerdictDecisionInput,
): ZooReviewVerdict {
  if (!input.evidenceSupportsDecision) return "INCONCLUSIVE";
  if (input.validationRan && !input.validationPassed) return "FAIL";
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

/** Renders an enumerated, allowlisted evidence plan: numbered items with the
 * exact command, purpose, captured data, and unit cost. */
export function renderZooEvidencePlan(plan: ZooEvidencePlan): string {
  return plan.items.map((item, index) => {
    const args = item.args.map((arg) =>
      /[\s<>]/.test(arg) && item.args[0] === "api" ? `'${arg}'` : arg
    );
    const command = `${item.program} ${args.join(" ")}`;
    const condition = item.condition ? ` Only: ${item.condition}.` : "";
    return `${
      index + 1
    }. \`<id=${item.id}>\` \`${command}\` — ${item.purpose} Captures: ${
      item.captures.join("; ")
    }. Budget: ${item.unitCost} unit(s).${condition}`;
  }).join("\n");
}

/** Renders the budget line for a plan, including the partition so the
 * rendered workflow can never drift from the enforced reservations. */
export function renderZooEvidenceBudget(plan: ZooEvidencePlan): string {
  return `Planned evidence units: ${
    zooEvidencePlanUnits(plan)
  } (executed ceiling ${
    zooPlanExecutedUnits(plan)
  }) of at most ${MAX_ZOO_REVIEW_EVIDENCE_UNITS}, reserved: ${ZOO_EVIDENCE_BUDGET_PARTITION.snapshot} snapshot (the one conditional protective-history query shares this reservation and runs only while a snapshot unit remains), ${ZOO_EVIDENCE_BUDGET_PARTITION.ciSynthesis} CI synthesis, ${ZOO_EVIDENCE_BUDGET_PARTITION.runtimeIntrospection} runtime introspection, ${ZOO_EVIDENCE_BUDGET_PARTITION.targetedValidation} targeted validation (one unit = one executed program, API request, or pipeline stage that executes a program).`;
}

// ---------------------------------------------------------------------------
// Triggered prompt-change checklist and evidence rules (narrowly shared by the
// lightweight and parallel review workflows)
// ---------------------------------------------------------------------------

/** A diff triggers the prompt-change checklist when it alters executable
 * model instructions (prompt text, persona rules, delegation contracts,
 * validation gates) or makes or revises a claim about reliability, safety,
 * tool use, cost, or latency. */
export const ZOO_PROMPT_CHANGE_TRIGGER =
  "changes executable model instructions (prompt text, agent persona rules, delegation contracts, validation gates) or makes or revises a claim about reliability, safety, tool use, cost, or latency";

/** The compact checklist applied to every triggered item. */
export const ZOO_PROMPT_CHANGE_CHECKLIST_FIELDS = [
  "Claim",
  "Path",
  "Evidence",
  "Gate",
  "Cost",
] as const;

/** Stages a triggered item traces when applicable, in execution order. */
export const ZOO_PROMPT_CHANGE_TRACE_STAGES = [
  "construction/delivery",
  "model output",
  "validation",
  "normalization",
  "fallback",
  "final result",
  "mistake/accounting",
] as const;

/** Evidence levels for triggered items, weakest to strongest. */
export const ZOO_PROMPT_CHANGE_EVIDENCE_LEVELS = [
  "construction test",
  "deterministic runtime contract",
  "recorded model behavior",
  "comparative model evaluation",
] as const;

export type ZooPromptChangeEvidenceLevel =
  (typeof ZOO_PROMPT_CHANGE_EVIDENCE_LEVELS)[number];

/** Evidence rules both workflows state verbatim for triggered items. */
export const ZOO_PROMPT_CHANGE_EVIDENCE_RULES = {
  exemption:
    "Verified spelling, format, or example corrections with unchanged meaning need only a semantic-equivalence check plus the construction checks (type check and tests); no model evaluation is demanded for them.",
  constructionLimits:
    "Construction tests do not prove compliance, and runtime fixtures do not prove prevention rates.",
  lowRiskWording:
    "Low-risk wording with unchanged safeguards need not block approval for an absent model evaluation.",
  measuredClaims:
    "A claimed measured improvement requires relevant comparative evidence or a narrower claim.",
  narrowingLimit: "Narrowing a claim does not resolve material safety risk.",
  reuse:
    "Reuse relevant version-matched evidence instead of demanding a fresh evaluation.",
  unknownEffects:
    "Unknown effects are not zero: record them as unmeasured, never as no impact.",
  costClaimMetrics:
    "Cost or latency claims use total task metrics: extra input/output tokens, recovery, retries, failures, and tool calls; state cost per attempt and per successful task, model/prompt/runtime versions, repetitions, cache conditions, and sample limits when evidence exists.",
  noInventedMeasurement:
    "Never invent measurements, and never require live services for harmless wording.",
} as const;

export type ZooPromptChangeCategory =
  | "meaning-preserving-correction"
  | "wording-unchanged-safeguards"
  | "executable-instruction"
  | "reliability-or-safety-claim"
  | "tool-use-claim"
  | "cost-or-latency-claim";

export interface ZooPromptChangeDispositionInput {
  category: ZooPromptChangeCategory;
  /** Verified by diff comparison: the correction preserves meaning. */
  meaningUnchanged: boolean;
  /** Safeguards, guardrails, and tool permissions are unchanged. */
  safeguardsUnchanged: boolean;
  /** The change or its message claims a measured improvement. */
  claimsMeasuredImprovement: boolean;
  /** Relevant version-matched comparative evidence exists. */
  relevantComparativeEvidenceAvailable: boolean;
  /** The change carries material safety risk. */
  materialSafetyRisk: boolean;
}

export interface ZooPromptChangeDisposition {
  /** False only for verified meaning-preserving corrections. */
  checklistRequired: boolean;
  /** True when semantic equivalence plus construction checks are the only gate. */
  semanticEquivalenceOnly: boolean;
  /** Approval may not proceed while no relevant evidence exists. */
  absentModelEvalBlocksApproval: boolean;
  /** The claim must narrow or produce comparative evidence. */
  requiresComparativeEvidenceOrNarrowerClaim: boolean;
  /** The Cost row must carry total task metrics. */
  totalTaskCostMetricsRequired: boolean;
  reasons: string[];
}

/** Decision table for one triggered prompt-change item. Meaning-preserving
 * corrections reduce to semantic equivalence plus construction checks.
 * Low-risk wording with unchanged safeguards never blocks on an absent model
 * evaluation. Measured-improvement claims without comparative evidence must
 * narrow or produce evidence. Material safety risk is never resolved by
 * narrowing: approval waits until relevant evidence exists. */
export function dispositionZooPromptChange(
  input: ZooPromptChangeDispositionInput,
): ZooPromptChangeDisposition {
  if (
    input.category === "meaning-preserving-correction" &&
    input.meaningUnchanged
  ) {
    return {
      checklistRequired: false,
      semanticEquivalenceOnly: true,
      absentModelEvalBlocksApproval: false,
      requiresComparativeEvidenceOrNarrowerClaim: false,
      totalTaskCostMetricsRequired: false,
      reasons: [
        "verified meaning-preserving correction: semantic-equivalence and construction checks only",
      ],
    };
  }
  const reasons: string[] = [];
  if (
    input.category === "meaning-preserving-correction" &&
    !input.meaningUnchanged
  ) {
    reasons.push(
      "the correction is not meaning-preserving, so the exemption no longer applies",
    );
  }
  const lowRiskWording = input.category === "wording-unchanged-safeguards" &&
    input.safeguardsUnchanged;
  const measuredWithoutEvidence = input.claimsMeasuredImprovement &&
    !input.relevantComparativeEvidenceAvailable;
  if (measuredWithoutEvidence) {
    reasons.push(
      "claimed measured improvement lacks relevant comparative evidence: narrow the claim or supply a version-matched comparison",
    );
  }
  if (lowRiskWording && !measuredWithoutEvidence) {
    reasons.push(
      "low-risk wording with unchanged safeguards: approval is not blocked by an absent model evaluation",
    );
  }
  if (input.materialSafetyRisk) {
    reasons.push(
      "narrowing does not resolve material safety risk: approval waits for relevant evidence",
    );
  }
  if (
    !input.materialSafetyRisk && !input.claimsMeasuredImprovement &&
    !input.relevantComparativeEvidenceAvailable
  ) {
    reasons.push(
      "unknown effects are not zero: record the evidence level and mark the cost unmeasured",
    );
  }
  if (input.category === "cost-or-latency-claim") {
    reasons.push("the Cost row carries total task metrics");
  }
  return {
    checklistRequired: true,
    semanticEquivalenceOnly: false,
    absentModelEvalBlocksApproval: input.materialSafetyRisk &&
      !input.relevantComparativeEvidenceAvailable,
    requiresComparativeEvidenceOrNarrowerClaim: measuredWithoutEvidence,
    totalTaskCostMetricsRequired: input.category === "cost-or-latency-claim",
    reasons,
  };
}

/** Renders the checklist fields, trace stages, and evidence-level vocabulary
 * as compact sentences. */
export function renderZooPromptChangeChecklistFields(): string {
  return `Record every triggered item as ${
    ZOO_PROMPT_CHANGE_CHECKLIST_FIELDS.join(" / ")
  }, and trace the applicable stages: ${
    ZOO_PROMPT_CHANGE_TRACE_STAGES.join(" → ")
  }. Evidence levels, weakest to strongest: ${
    ZOO_PROMPT_CHANGE_EVIDENCE_LEVELS.join(" → ")
  }.`;
}

/** Renders the shared evidence rules as consecutive sentences. */
export function renderZooPromptChangeEvidenceRules(): string {
  return Object.values(ZOO_PROMPT_CHANGE_EVIDENCE_RULES).join(" ");
}
