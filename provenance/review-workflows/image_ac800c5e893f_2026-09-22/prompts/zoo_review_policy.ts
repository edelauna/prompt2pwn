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
 */

// ---------------------------------------------------------------------------
// Budget policy (per executed program/API request, never per shell wrapper)
// ---------------------------------------------------------------------------

/** Hard ceiling on read-only evidence units for the lightweight workflow.
 * Equals the unit total of the largest enumerated evidence plan
 * (`ZOO_BRANCH_EVIDENCE_PLAN`), so the pre-enumerated plan always fits. */
export const MAX_ZOO_REVIEW_EVIDENCE_UNITS = 10;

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
  mode: "branch" | "pr-exact-match" | "pr-remote-only";
  items: readonly ZooEvidenceItem[];
}

/** Total budget units a plan consumes when executed as enumerated. */
export function zooEvidencePlanUnits(plan: ZooEvidencePlan): number {
  return plan.items.reduce((sum, item) => sum + item.unitCost, 0);
}

/** A plan is budget-coherent only when its enumerated units fit the ceiling. */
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
// PR evidence plans: identity + base/head SHAs + exact-match or remote-only
// ---------------------------------------------------------------------------

/** PR targets, exact-match path: the local repository identity and HEAD match
 * the PR repository and head SHA, so local files may be used as evidence. */
export const ZOO_PR_EXACT_MATCH_EVIDENCE_PLAN: ZooEvidencePlan = {
  mode: "pr-exact-match",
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
      id: "pr-view",
      purpose:
        "Resolve the PR's comparison base (baseRefOid), head SHA (headRefOid), head repository identity, and URL from the GitHub API.",
      program: "gh",
      args: [
        "pr",
        "view",
        "<number>",
        "--json",
        "baseRefOid,headRefOid,headRepositoryOwner,headRepository,isCrossRepository,url",
      ],
      captures: [
        "PR base SHA (baseRefOid, the comparison base)",
        "PR head SHA (headRefOid)",
        "PR head repository identity",
        "PR URL",
      ],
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
      id: "pr-diff",
      purpose:
        "Capture the complete PR patch from the GitHub API, including deleted-file preimages as patch text.",
      program: "gh",
      args: ["pr", "diff", "<number>"],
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
      id: "pr-remote-view",
      purpose:
        "Resolve the PR's base/head SHAs, head repository identity, and URL from the GitHub API to establish the exact mismatch.",
      program: "gh",
      args: [
        "pr",
        "view",
        "<number>",
        "--json",
        "baseRefOid,headRefOid,headRepositoryOwner,headRepository,isCrossRepository,url",
      ],
      captures: [
        "PR base SHA (baseRefOid, the comparison base)",
        "PR head SHA (headRefOid)",
        "PR head repository identity",
        "PR URL",
      ],
      unitCost: 1,
    },
    {
      id: "pr-remote-diff",
      purpose:
        "Retrieve the complete PR patch in the single bounded remote evidence operation; it substitutes for local file contents.",
      program: "gh",
      args: ["pr", "diff", "<number>"],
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
  ZOO_PR_EXACT_MATCH_EVIDENCE_PLAN,
  ZOO_PR_REMOTE_ONLY_EVIDENCE_PLAN,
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
  validationPassed: boolean;
  /** The local snapshot and collected evidence support a decision at all
   * (verifiable fingerprint, hash-verified untracked set, diff evidence). */
  evidenceSupportsDecision: boolean;
  /** Risk-based escalation criteria are met (judgment insufficient). */
  materialUncertainty: boolean;
}

/** Decides the single review verdict. Precedence: evidence sufficiency,
 * then escalation, then findings/gaps, then validation, then pass. A pass
 * requires zero actionable findings and no material coverage gaps; a
 * successful validation never overrides semantic findings. */
export function decideZooReviewVerdict(
  input: ZooVerdictDecisionInput,
): ZooReviewVerdict {
  if (!input.evidenceSupportsDecision) return "INCONCLUSIVE";
  if (input.materialUncertainty) return "ESCALATE";
  if (input.actionableFindings > 0 || input.materialCoverageGaps > 0) {
    return "FAIL";
  }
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
    const command = `${item.program} ${item.args.join(" ")}`;
    const condition = item.condition ? ` Only: ${item.condition}.` : "";
    return `${
      index + 1
    }. \`<id=${item.id}>\` \`${command}\` — ${item.purpose} Captures: ${
      item.captures.join("; ")
    }. Budget: ${item.unitCost} unit(s).${condition}`;
  }).join("\n");
}

/** Renders the budget line for a plan. */
export function renderZooEvidenceBudget(plan: ZooEvidencePlan): string {
  return `Planned evidence units: ${
    zooEvidencePlanUnits(plan)
  } of at most ${MAX_ZOO_REVIEW_EVIDENCE_UNITS} (one unit = one executed program, API request, or pipeline stage that executes a program).`;
}
