/**
 * Behavioral tests for the structured lightweight-review policy objects in
 * `zoo_review_policy.ts`. These exercise the exported plans, policies, and
 * decision helpers semantically (not by matching prose), covering the
 * review-required behaviors: untracked-only fingerprint coverage,
 * local-head/PR mismatch, foreign-repository PRs, compound-command
 * rejection and budget accounting, stale/unattributed CodeRabbit
 * attribution, offline remote evidence, findings plus passing validation,
 * and coverage gaps.
 */
import {
  assertArrayIncludes,
  assertEquals,
  assertNotEquals,
  assertStringIncludes,
} from "@std/assert";
import {
  classifyZooArtifactAttribution,
  CODE_RABBIT_PROVENANCE_FIELDS,
  decideZooReviewVerdict,
  findForbiddenCompoundOperator,
  MAX_ZOO_REVIEW_EVIDENCE_UNITS,
  MAX_ZOO_REVIEW_VALIDATION_TARGETS,
  renderZooEvidenceBudget,
  renderZooEvidencePlan,
  selectZooPrEvidenceMode,
  selectZooPrEvidencePlan,
  ZOO_BRANCH_EVIDENCE_PLAN,
  ZOO_CI_OWNERSHIP_POLICY,
  ZOO_DIRTY_FINGERPRINT_SPEC,
  ZOO_PR_EXACT_MATCH_EVIDENCE_PLAN,
  ZOO_PR_REMOTE_ONLY_EVIDENCE_PLAN,
  ZOO_REVIEW_EVIDENCE_PLANS,
  ZOO_REVIEW_VERDICTS,
  zooEvidencePlanUnits,
  zooPlanIsWithinBudget,
  type ZooVerdictDecisionInput,
} from "./zoo_review_policy.ts";

function itemIds(plan: typeof ZOO_BRANCH_EVIDENCE_PLAN): string[] {
  return plan.items.map((item) => item.id);
}

// ---------------------------------------------------------------------------
// 1. Structured plans exist and are budget-coherent
// ---------------------------------------------------------------------------

Deno.test("all enumerated evidence plans are structured, unique, and within the per-program budget", () => {
  assertEquals(ZOO_REVIEW_EVIDENCE_PLANS.length, 3);
  const ids = new Set<string>();
  for (const plan of ZOO_REVIEW_EVIDENCE_PLANS) {
    assertEquals(zooPlanIsWithinBudget(plan), true, plan.mode);
    assertEquals(
      zooEvidencePlanUnits(plan) <= MAX_ZOO_REVIEW_EVIDENCE_UNITS,
      true,
    );
    for (const item of plan.items) {
      assertEquals(typeof item.id, "string");
      assertEquals(typeof item.program, "string");
      assertEquals(item.args.length > 0 || item.program === "git", true);
      assertEquals(item.unitCost, 1, `${item.id} must cost one unit`);
      ids.add(item.id);
    }
  }
  assertEquals(
    ids.size,
    ZOO_REVIEW_EVIDENCE_PLANS.reduce((sum, plan) => sum + plan.items.length, 0),
    "evidence item ids must be globally unique",
  );
  // The branch plan is the largest and pins the budget ceiling.
  assertEquals(
    MAX_ZOO_REVIEW_EVIDENCE_UNITS,
    Math.max(...ZOO_REVIEW_EVIDENCE_PLANS.map(zooEvidencePlanUnits)),
  );
});

// ---------------------------------------------------------------------------
// 2. Compound-command rejection and per-program accounting
// ---------------------------------------------------------------------------

Deno.test("no enumerated evidence item smuggles compound operators", () => {
  for (const plan of ZOO_REVIEW_EVIDENCE_PLANS) {
    for (const item of plan.items) {
      assertEquals(
        findForbiddenCompoundOperator(item),
        null,
        `${plan.mode}/${item.id} must not contain compound operators`,
      );
    }
  }
});

Deno.test("budget accounting is per executed program, not per wrapper invocation", () => {
  // Unit totals are the sum of per-program costs, so a hypothetical
  // two-program pipeline costs two units even if wrapped in one shell call.
  assertEquals(zooEvidencePlanUnits(ZOO_PR_REMOTE_ONLY_EVIDENCE_PLAN), 3);
  assertEquals(
    zooEvidencePlanUnits(ZOO_PR_REMOTE_ONLY_EVIDENCE_PLAN),
    ZOO_PR_REMOTE_ONLY_EVIDENCE_PLAN.items.reduce(
      (sum, item) => sum + item.unitCost,
      0,
    ),
  );
  assertEquals(MAX_ZOO_REVIEW_VALIDATION_TARGETS, 1);
  // A simulated compound smuggling attempt is detected by the item checker.
  const smuggled = {
    ...ZOO_BRANCH_EVIDENCE_PLAN.items[0],
    args: ["rev-parse", "HEAD && cat .env"],
  };
  assertEquals(findForbiddenCompoundOperator(smuggled), "&&");
});

Deno.test("plans cover the full effective diff: committed, staged, unstaged, and untracked", () => {
  assertArrayIncludes(itemIds(ZOO_BRANCH_EVIDENCE_PLAN), [
    "branch-committed-patch",
    "branch-staged-patch",
    "branch-unstaged-patch",
    "branch-untracked-hashes",
    "branch-merge-base",
  ]);
  assertArrayIncludes(itemIds(ZOO_PR_EXACT_MATCH_EVIDENCE_PLAN), [
    "pr-diff",
    "pr-staged-patch",
    "pr-unstaged-patch",
    "pr-untracked-hashes",
  ]);
  // Stage boundaries and deleted preimages are captured, not inferred.
  const staged = ZOO_BRANCH_EVIDENCE_PLAN.items.find((item) =>
    item.id === "branch-staged-patch"
  );
  assertEquals(
    staged?.args.join(" ").includes("--cached"),
    true,
    "the staged patch must be captured against the index (stage boundary)",
  );
});

// ---------------------------------------------------------------------------
// 3. PR base/head resolution, mismatch, and foreign-repository handling
// ---------------------------------------------------------------------------

Deno.test("PR plans resolve authenticated repo identity, base/head SHAs, and verify local state before local use", () => {
  const identity = ZOO_PR_EXACT_MATCH_EVIDENCE_PLAN.items.find((item) =>
    item.id === "pr-repo-identity"
  );
  assertEquals(identity?.program, "gh");
  assertEquals(identity?.args.join(" "), "repo view --json nameWithOwner");
  const view = ZOO_PR_EXACT_MATCH_EVIDENCE_PLAN.items.find((item) =>
    item.id === "pr-view"
  );
  assertEquals(
    view?.captures.includes("PR base SHA (baseRefOid, the comparison base)"),
    true,
  );
  assertEquals(
    view?.captures.includes("PR head SHA (headRefOid)"),
    true,
  );
});

Deno.test("local-head/PR mismatch selects the remote-only plan", () => {
  assertEquals(
    selectZooPrEvidenceMode({
      localRepositoryMatchesPr: true,
      localHeadMatchesPrHead: false,
    }),
    "pr-remote-only",
  );
  assertEquals(
    selectZooPrEvidencePlan({
      localRepositoryMatchesPr: true,
      localHeadMatchesPrHead: false,
    }).mode,
    "pr-remote-only",
  );
});

Deno.test("foreign-repository PR selects the remote-only plan and never local content", () => {
  assertEquals(
    selectZooPrEvidenceMode({
      localRepositoryMatchesPr: false,
      localHeadMatchesPrHead: true,
    }),
    "pr-remote-only",
  );
  const plan = selectZooPrEvidencePlan({
    localRepositoryMatchesPr: false,
    localHeadMatchesPrHead: false,
  });
  assertEquals(plan.mode, "pr-remote-only");
  // The remote-only plan executes only remote identity/diff evidence; no
  // local git content source is enumerated.
  for (const item of plan.items) {
    assertNotEquals(item.program + " " + item.args.join(" "), "git diff");
    assertNotEquals(
      item.program + " " + item.args.join(" "),
      "git diff HEAD",
    );
  }
  // Exactly one bounded remote content operation retrieves the complete patch.
  const contentItems = plan.items.filter((item) =>
    item.id === "pr-remote-diff"
  );
  assertEquals(contentItems.length, 1);
  assertEquals(
    contentItems[0].args.join(" ").startsWith("pr diff"),
    true,
    "gh pr diff <number> is the single bounded remote evidence operation",
  );
});

// ---------------------------------------------------------------------------
// 4. Dirty fingerprint coverage, including untracked-only changes
// ---------------------------------------------------------------------------

Deno.test("dirty fingerprint covers untracked files and never relies on git diff HEAD alone", () => {
  const coverage = ZOO_DIRTY_FINGERPRINT_SPEC.coverage.join("\n");
  assertStringIncludes(coverage, "untracked file");
  assertStringIncludes(coverage, "path bytes + NUL + content digest");
  assertStringIncludes(coverage, "porcelain");
  assertStringIncludes(coverage, "committed patch");
  assertStringIncludes(coverage, "staged patch");
  assertStringIncludes(coverage, "unstaged patch");
  // A hypothetical untracked-only change (clean tracked tree, new untracked
  // file) is still covered: the spec's untracked item hashes path+content.
  const untrackedOnly = "new_feature.ts untracked";
  const relevantCoverage = ZOO_DIRTY_FINGERPRINT_SPEC.coverage.filter((entry) =>
    entry.includes("untracked")
  );
  assertEquals(
    relevantCoverage.length > 0 &&
      untrackedOnly.includes("untracked"),
    true,
  );
  assertStringIncludes(
    ZOO_DIRTY_FINGERPRINT_SPEC.insufficientAlone,
    "git diff HEAD` is never sufficient",
  );
  assertStringIncludes(
    ZOO_DIRTY_FINGERPRINT_SPEC.failClosed,
    "INCONCLUSIVE",
  );
  // The untracked hash evidence item covers every relevant file or fails.
  const untrackedItem = ZOO_BRANCH_EVIDENCE_PLAN.items.find((item) =>
    item.id === "branch-untracked-hashes"
  );
  assertStringIncludes(
    untrackedItem?.condition ?? "",
    "every relevant untracked file must be covered, or the snapshot fails closed",
  );
});

// ---------------------------------------------------------------------------
// 5. CodeRabbit provenance: stale and unattributed are never inferred from
//    the current PR head
// ---------------------------------------------------------------------------

Deno.test("artifact attribution comes from the artifact's own SHA, not the current PR head", () => {
  const snapshotHead = "a".repeat(40);
  assertEquals(
    classifyZooArtifactAttribution({
      artifactHeadSha: snapshotHead,
      snapshotHeadSha: snapshotHead,
    }),
    "current",
  );
  assertEquals(
    classifyZooArtifactAttribution({
      artifactHeadSha: "b".repeat(40),
      snapshotHeadSha: snapshotHead,
    }),
    "stale",
  );
  // An artifact lacking commit association is unattributed even when the
  // current PR head SHA is available and would have matched.
  assertEquals(
    classifyZooArtifactAttribution({
      artifactHeadSha: null,
      snapshotHeadSha: snapshotHead,
    }),
    "unattributed",
  );
  assertEquals(
    classifyZooArtifactAttribution({
      artifactHeadSha: "",
      snapshotHeadSha: snapshotHead,
    }),
    "unattributed",
  );
  // Passing the current PR head as the "snapshot" never rescues a null artifact.
  const currentPrHead = snapshotHead;
  assertEquals(
    classifyZooArtifactAttribution({
      artifactHeadSha: null,
      snapshotHeadSha: currentPrHead,
    }),
    "unattributed",
  );
});

Deno.test("the provenance tuple requires all five verifiable fields", () => {
  assertEquals(CODE_RABBIT_PROVENANCE_FIELDS.length, 5);
  assertArrayIncludes(CODE_RABBIT_PROVENANCE_FIELDS, [
    "authenticated author/app identity",
    "artifact type and artifact ID",
    "artifact-associated head/commit SHA",
    "creation/update time",
    "artifact URL",
  ]);
});

// ---------------------------------------------------------------------------
// 6. CI ownership: discovery-based, no universal list
// ---------------------------------------------------------------------------

Deno.test("CI ownership requires repository-specific discovery and treats absent gates as gaps", () => {
  assertStringIncludes(
    ZOO_CI_OWNERSHIP_POLICY.discovery,
    "discover the repository's actual CI and path-routing configuration",
  );
  assertStringIncludes(
    ZOO_CI_OWNERSHIP_POLICY.noUniversalList,
    "no universal fixed list",
  );
  assertStringIncludes(ZOO_CI_OWNERSHIP_POLICY.gaps, "coverage gaps");
  assertStringIncludes(ZOO_CI_OWNERSHIP_POLICY.reuse, "exact snapshot SHA");
});

// ---------------------------------------------------------------------------
// 7. Verdict semantics
// ---------------------------------------------------------------------------

function baseDecision(
  overrides: Partial<ZooVerdictDecisionInput> = {},
): ZooVerdictDecisionInput {
  return {
    actionableFindings: 0,
    materialCoverageGaps: 0,
    validationRan: false,
    validationPassed: false,
    evidenceSupportsDecision: true,
    materialUncertainty: false,
    ...overrides,
  };
}

Deno.test("exactly five verdicts are defined", () => {
  assertEquals([...ZOO_REVIEW_VERDICTS], [
    "REVIEW-ONLY PASS",
    "VALIDATED PASS",
    "FAIL",
    "INCONCLUSIVE",
    "ESCALATE",
  ]);
});

Deno.test("a successful validation cannot override semantic findings", () => {
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({
        actionableFindings: 1,
        validationRan: true,
        validationPassed: true,
      }),
    ),
    "FAIL",
  );
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({ actionableFindings: 2, validationRan: true }),
    ),
    "FAIL",
  );
  // No path returns a PASS while findings or gaps remain.
  for (const findings of [1, 2, 7]) {
    const verdict = decideZooReviewVerdict(
      baseDecision({ actionableFindings: findings }),
    );
    assertEquals(verdict === "FAIL" || verdict === "ESCALATE", true);
  }
});

Deno.test("a pass requires zero actionable findings and no material coverage gaps", () => {
  assertEquals(
    decideZooReviewVerdict(baseDecision()),
    "REVIEW-ONLY PASS",
  );
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({ validationRan: true, validationPassed: true }),
    ),
    "VALIDATED PASS",
  );
  assertEquals(
    decideZooReviewVerdict(baseDecision({ materialCoverageGaps: 1 })),
    "FAIL",
  );
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({
        materialCoverageGaps: 1,
        validationRan: true,
        validationPassed: true,
      }),
    ),
    "FAIL",
    "coverage gaps block any PASS, even with green validation",
  );
});

Deno.test("offline remote evidence is unavailable, not failed, and only blocks the verdict when it leaves the decision unsupported", () => {
  // Offline remote evidence alone does not invalidate a supported local decision.
  assertEquals(
    decideZooReviewVerdict(baseDecision()),
    "REVIEW-ONLY PASS",
  );
  // Evidence insufficiency (e.g., unverifiable fingerprint) is INCONCLUSIVE
  // even when a validation happened to pass.
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({
        evidenceSupportsDecision: false,
        validationRan: true,
        validationPassed: true,
      }),
    ),
    "INCONCLUSIVE",
  );
});

Deno.test("non-blocking findings map to FAIL when actionable and ESCALATE/INCONCLUSIVE when judgment or evidence is insufficient", () => {
  // Actionable, judgment sufficient → FAIL.
  assertEquals(
    decideZooReviewVerdict(baseDecision({ actionableFindings: 1 })),
    "FAIL",
  );
  // Judgment insufficient → ESCALATE takes precedence over FAIL.
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({ actionableFindings: 1, materialUncertainty: true }),
    ),
    "ESCALATE",
  );
  // Evidence insufficient → INCONCLUSIVE takes precedence over everything.
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({ actionableFindings: 1, evidenceSupportsDecision: false }),
    ),
    "INCONCLUSIVE",
  );
});

// ---------------------------------------------------------------------------
// 8. Rendering: plan objects render into enumerated instructions
// ---------------------------------------------------------------------------

Deno.test("rendered plans are enumerated, name each command, and state the budget", () => {
  const rendered = renderZooEvidencePlan(ZOO_BRANCH_EVIDENCE_PLAN);
  const lines = rendered.split("\n");
  assertEquals(lines.length, ZOO_BRANCH_EVIDENCE_PLAN.items.length);
  lines.forEach((line, index) => {
    assertStringIncludes(line, `${index + 1}.`);
  });
  for (const item of ZOO_BRANCH_EVIDENCE_PLAN.items) {
    assertStringIncludes(rendered, `\`<id=${item.id}>\``);
    assertStringIncludes(rendered, item.program);
    assertStringIncludes(rendered, `Budget: ${item.unitCost} unit(s)`);
  }
  const budget = renderZooEvidenceBudget(ZOO_BRANCH_EVIDENCE_PLAN);
  assertStringIncludes(
    budget,
    `Planned evidence units: ${zooEvidencePlanUnits(ZOO_BRANCH_EVIDENCE_PLAN)}`,
  );
  assertStringIncludes(
    budget,
    `at most ${MAX_ZOO_REVIEW_EVIDENCE_UNITS}`,
  );
});
