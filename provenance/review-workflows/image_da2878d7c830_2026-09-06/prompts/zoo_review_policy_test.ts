/**
 * Behavioral tests for the structured lightweight-review policy objects in
 * `zoo_review_policy.ts`. These exercise the exported plans, policies, and
 * decision helpers semantically (not by matching prose), covering the
 * review-required behaviors: the shared PR evidence gate plus two
 * continuations without metadata repetition, budget minima/maxima and the
 * one-optional-action reservation, untracked-only fingerprint coverage,
 * case-insensitive identity comparison, nullable-fork-metadata coherence,
 * required-check TSV parsing with the exact-head gate, host gh 2.45
 * compatibility (REST metadata, never `baseRefOid`, no `gh pr checks
 * --json`), repository scoping, deterministic shell-quoted command
 * rendering, stale/unattributed CodeRabbit attribution, offline remote
 * evidence, findings plus passing validation, metadata incompatibility, and
 * coverage gaps.
 */
import {
  assertArrayIncludes,
  assertEquals,
  assertNotEquals,
  assertStringIncludes,
} from "@std/assert";
import {
  classifyZooArtifactAttribution,
  classifyZooPrMetadataEvidence,
  CODE_RABBIT_PROVENANCE_FIELDS,
  decideZooReviewVerdict,
  findForbiddenCompoundOperator,
  GH_2_45_PR_CHECKS_FLAGS,
  GH_2_45_PR_VIEW_JSON_FIELDS,
  MAX_ZOO_REVIEW_EVIDENCE_UNITS,
  MAX_ZOO_REVIEW_VALIDATION_TARGETS,
  MIN_ZOO_REVIEW_RESERVED_EVIDENCE_UNITS,
  parseZooPrRestMetadata,
  parseZooPrReviewProvenance,
  parseZooRequiredChecksOutput,
  renderZooEvidenceBudget,
  renderZooEvidencePlan,
  selectZooPrContinuationPlan,
  selectZooPrEvidenceMode,
  shellQuoteZooArgument,
  validateZooPrRestMetadataTarget,
  ZOO_BRANCH_EVIDENCE_PLAN,
  ZOO_CHECK_ROLLUP_JSON_FIELDS,
  ZOO_CI_OWNERSHIP_POLICY,
  ZOO_DIRTY_FINGERPRINT_SPEC,
  ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
  ZOO_PR_OPTIONAL_ACTION_CI_EVIDENCE_UNITS,
  ZOO_PR_OPTIONAL_ACTION_VALIDATION_UNITS,
  ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN,
  ZOO_PR_REST_METADATA_ARGS,
  ZOO_PR_REST_METADATA_JQ,
  ZOO_PR_REVIEW_PROVENANCE_ARGS,
  ZOO_PR_REVIEW_PROVENANCE_JQ,
  ZOO_PR_SHARED_GATE_PLAN,
  ZOO_REQUIRED_CHECK_KNOWN_STATES,
  ZOO_REVIEW_EVIDENCE_PLANS,
  ZOO_REVIEW_VERDICTS,
  zooBudgetAdmitsOptionalAction,
  zooBudgetReservesOneOptionalAction,
  zooCanonicalPrUrlMatches,
  zooEvidencePlanUnits,
  zooForkMetadataIsCoherent,
  zooPlanIsWithinBudget,
  zooPlanMandatoryUnits,
  zooPlanOptionalUnits,
  zooPrContinuationInputFromFacts,
  type ZooPrRestMetadata,
  type ZooRequiredCheckLine,
  zooRequiredChecksIndicateFailure,
  zooSlugEquals,
  type ZooVerdictDecisionInput,
} from "./zoo_review_policy.ts";

function itemIds(plan: typeof ZOO_BRANCH_EVIDENCE_PLAN): string[] {
  return plan.items.map((item) => item.id);
}

function findItem(
  plan: typeof ZOO_BRANCH_EVIDENCE_PLAN,
  id: string,
): typeof ZOO_BRANCH_EVIDENCE_PLAN.items[number] {
  const item = plan.items.find((candidate) => candidate.id === id);
  assertEquals(item !== undefined, true, `missing evidence item ${id}`);
  return item!;
}

// ---------------------------------------------------------------------------
// 1. Structured plans exist and are budget-coherent
// ---------------------------------------------------------------------------

Deno.test("all enumerated evidence plans are structured, unique, and within the per-program budget", () => {
  assertEquals(ZOO_REVIEW_EVIDENCE_PLANS.length, 4);
  const ids = new Set<string>();
  for (const plan of ZOO_REVIEW_EVIDENCE_PLANS) {
    assertEquals(zooPlanIsWithinBudget(plan), true, plan.mode);
    assertEquals(
      zooEvidencePlanUnits(plan) <= MAX_ZOO_REVIEW_EVIDENCE_UNITS,
      true,
    );
    assertEquals(
      zooPlanMandatoryUnits(plan) + zooPlanOptionalUnits(plan),
      zooEvidencePlanUnits(plan),
      plan.mode,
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
});

Deno.test("the PR plans are one shared gate plus two continuations with the asserted minima and maxima", () => {
  // The shared gate: three mandatory units.
  assertEquals(ZOO_PR_SHARED_GATE_PLAN.mode, "pr-gate");
  assertEquals(zooEvidencePlanUnits(ZOO_PR_SHARED_GATE_PLAN), 3);
  assertEquals(zooPlanMandatoryUnits(ZOO_PR_SHARED_GATE_PLAN), 3);
  assertEquals(zooPlanOptionalUnits(ZOO_PR_SHARED_GATE_PLAN), 0);
  // The exact-local continuation: six mandatory units plus the optional
  // three-unit CI/CodeRabbit bundle.
  assertEquals(ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN.mode, "pr-exact-local");
  assertEquals(zooPlanMandatoryUnits(ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN), 6);
  assertEquals(
    zooPlanOptionalUnits(ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN),
    ZOO_PR_OPTIONAL_ACTION_CI_EVIDENCE_UNITS,
  );
  assertEquals(
    ZOO_PR_OPTIONAL_ACTION_CI_EVIDENCE_UNITS,
    3,
    "the CI/CodeRabbit bundle is rollup + required-checks + provenance",
  );
  assertEquals(
    zooEvidencePlanUnits(ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN),
    9,
  );
  // The remote-only continuation: a single bounded unit.
  assertEquals(ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN.mode, "pr-remote-only");
  assertEquals(zooEvidencePlanUnits(ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN), 1);
});

Deno.test("the ceiling leaves the mandatory path room for exactly one optional action", () => {
  const gateUnits = zooPlanMandatoryUnits(ZOO_PR_SHARED_GATE_PLAN);
  const exactLocalMandatory = zooPlanMandatoryUnits(
    ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
  );
  const remoteOnlyMandatory = zooPlanMandatoryUnits(
    ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN,
  );
  const mandatoryMaximum = gateUnits + Math.max(
    exactLocalMandatory,
    remoteOnlyMandatory,
  );
  // The default (mandatory-only) path must not consume the whole budget:
  // at least one unit stays reserved for exactly one optional action.
  assertEquals(
    zooBudgetReservesOneOptionalAction(mandatoryMaximum),
    true,
    "gate + exact-local mandatory units must reserve the one-optional-action unit",
  );
  assertEquals(
    mandatoryMaximum + MIN_ZOO_REVIEW_RESERVED_EVIDENCE_UNITS <=
      MAX_ZOO_REVIEW_EVIDENCE_UNITS,
    true,
  );
  // The explicitly selected CI/CodeRabbit bundle still fits the ceiling.
  assertEquals(
    zooBudgetAdmitsOptionalAction(
      mandatoryMaximum,
      ZOO_PR_OPTIONAL_ACTION_CI_EVIDENCE_UNITS,
    ),
    true,
  );
  assertEquals(
    mandatoryMaximum + ZOO_PR_OPTIONAL_ACTION_CI_EVIDENCE_UNITS,
    MAX_ZOO_REVIEW_EVIDENCE_UNITS,
    "the ceiling equals gate + exact-local mandatory + full CI/CodeRabbit bundle",
  );
  // But CI/CodeRabbit evidence AND targeted validation together exceed the
  // budget: the workflow must answer INCONCLUSIVE/ESCALATE, never silently
  // omit one.
  assertEquals(
    zooBudgetAdmitsOptionalAction(
      mandatoryMaximum,
      ZOO_PR_OPTIONAL_ACTION_CI_EVIDENCE_UNITS +
        ZOO_PR_OPTIONAL_ACTION_VALIDATION_UNITS,
    ),
    false,
    "both optional actions together must exceed the budget",
  );
  assertEquals(ZOO_PR_OPTIONAL_ACTION_VALIDATION_UNITS, 1);
  assertEquals(MAX_ZOO_REVIEW_VALIDATION_TARGETS, 1);
  // The remote-only mandatory path is well inside the reservation rule.
  assertEquals(
    zooBudgetReservesOneOptionalAction(gateUnits + remoteOnlyMandatory),
    true,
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
  assertEquals(zooEvidencePlanUnits(ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN), 1);
  assertEquals(
    zooEvidencePlanUnits(ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN),
    ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN.items.reduce(
      (sum, item) => sum + item.unitCost,
      0,
    ),
  );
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
  assertArrayIncludes(itemIds(ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN), [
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
// 3. Host gh 2.45 compatibility: REST metadata, never baseRefOid, no
//    `gh pr checks --json`, no required flags from the rollup
// ---------------------------------------------------------------------------

Deno.test("the gh 2.45 advertised-field fixture lacks baseRefOid and no plan ever requests it", () => {
  assertEquals(
    GH_2_45_PR_VIEW_JSON_FIELDS.advertised.includes("headRefOid"),
    true,
    "headRefOid is advertised by host gh 2.45.0 (used by the check-rollup item)",
  );
  assertEquals(
    GH_2_45_PR_VIEW_JSON_FIELDS.advertised.includes("statusCheckRollup"),
    true,
    "statusCheckRollup is advertised by host gh 2.45.0",
  );
  assertEquals(
    GH_2_45_PR_VIEW_JSON_FIELDS.advertised.includes("baseRefOid"),
    false,
    "baseRefOid is not advertised by host gh 2.45.0",
  );
  assertArrayIncludes(GH_2_45_PR_VIEW_JSON_FIELDS.absent, ["baseRefOid"]);
  // No plan item may request the absent field: every `--json` argument is
  // scanned for it.
  for (const plan of ZOO_REVIEW_EVIDENCE_PLANS) {
    for (const item of plan.items) {
      assertNotEquals(
        item.args.includes("baseRefOid"),
        true,
        `${plan.mode}/${item.id} must never request baseRefOid`,
      );
      for (const arg of item.args) {
        assertEquals(
          arg.includes("baseRefOid"),
          false,
          `${plan.mode}/${item.id} argument must not embed baseRefOid`,
        );
      }
    }
  }
});

Deno.test("required checks use the portable --required TSV form; gh pr checks --json is documented unavailable on 2.45", () => {
  assertEquals(
    GH_2_45_PR_CHECKS_FLAGS.available.includes("--required"),
    true,
    "--required exists on host gh 2.45.0 (verified against the installed CLI)",
  );
  assertEquals(
    GH_2_45_PR_CHECKS_FLAGS.unavailable.includes("--json"),
    true,
    "--json does not exist on host gh 2.45.0 (verified against the installed CLI)",
  );
  const required = findItem(
    ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
    "pr-required-checks",
  );
  assertEquals(required.program, "gh");
  assertEquals(
    required.args.join(" "),
    "pr checks <number> --repo <owner>/<repo> --required",
    "the required-checks item is the portable explicitly-scoped invocation",
  );
  assertEquals(required.args.includes("--json"), false);
  assertEquals(required.unitCost, 1);
  assertEquals(required.optional, true);
});

Deno.test("the check-rollup item makes no required-flags claim", () => {
  const rollup = findItem(
    ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
    "pr-check-rollup",
  );
  // Strip the explicit negative disclaimers, then require that no positive
  // required-flags claim remains: the rollup must not be presented as a
  // source of requiredness on gh 2.45.0.
  for (const text of [rollup.purpose, rollup.captures.join("\n")]) {
    const withoutDisclaimers = text
      .replaceAll(/this rollup carries no required-check flags[^.]*\./g, "")
      .replaceAll(/\(no required flags exist on gh 2\.45\.0\)/g, "");
    assertEquals(
      withoutDisclaimers.toLowerCase().includes("required flag"),
      false,
      "the rollup must not claim to expose required-check flags on gh 2.45.0",
    );
  }
  assertStringIncludes(
    rollup.captures.join("\n"),
    "no required flags exist on gh 2.45.0",
  );
});

// ---------------------------------------------------------------------------
// 4. Shared gate + two continuations: metadata resolved exactly once
// ---------------------------------------------------------------------------

Deno.test("the shared gate holds identity, local HEAD, and the single portable REST metadata request", () => {
  assertArrayIncludes(itemIds(ZOO_PR_SHARED_GATE_PLAN), [
    "pr-repo-identity",
    "pr-local-head",
    "pr-rest-metadata",
  ]);
  assertEquals(ZOO_PR_SHARED_GATE_PLAN.items.length, 3);
  const identity = findItem(ZOO_PR_SHARED_GATE_PLAN, "pr-repo-identity");
  assertEquals(identity.program, "gh");
  assertEquals(identity.args.join(" "), "repo view --json nameWithOwner");
  const localHead = findItem(ZOO_PR_SHARED_GATE_PLAN, "pr-local-head");
  assertEquals(localHead.args.join(" "), "rev-parse HEAD");
  const metadata = findItem(ZOO_PR_SHARED_GATE_PLAN, "pr-rest-metadata");
  assertEquals(metadata.program, "gh");
  assertEquals(
    [...metadata.args],
    [...ZOO_PR_REST_METADATA_ARGS],
    "PR metadata must be the single portable gh api REST request",
  );
  assertEquals(metadata.args[0], "api");
  assertEquals(metadata.args.includes("baseRefOid"), false);
  assertEquals(metadata.unitCost, 1);
});

Deno.test("neither continuation repeats the metadata or identity request", () => {
  for (
    const plan of [
      ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
      ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN,
    ]
  ) {
    for (
      const id of [
        "pr-rest-metadata",
        "pr-repo-identity",
        "pr-local-head",
        "pr-remote-rest-metadata",
      ]
    ) {
      assertEquals(
        plan.items.some((item) => item.id === id),
        false,
        `${plan.mode} must not repeat gate item ${id}`,
      );
    }
    // No continuation item may re-request the metadata endpoint (the
    // provenance request is a different, optional /reviews endpoint).
    assertEquals(
      plan.items.some((item) =>
        item.args.some((arg) => arg === "repos/<owner>/<repo>/pulls/<number>")
      ),
      false,
      "no continuation item may re-request the PR metadata endpoint",
    );
  }
});

Deno.test("both continuations resolve metadata through the shared gate with one portable scoped REST request, not gh pr view", () => {
  const metadata = findItem(ZOO_PR_SHARED_GATE_PLAN, "pr-rest-metadata");
  // The endpoint path scopes the request to the validated target.
  assertEquals(
    metadata.args.some((arg) => arg.startsWith("repos/<owner>/<repo>/pulls/")),
    true,
    "the REST endpoint must be scoped by path to the target repository and number",
  );
  // The jq projection is exactly one argument carrying the immutable facts.
  assertEquals(
    metadata.args[metadata.args.indexOf("--jq") + 1],
    ZOO_PR_REST_METADATA_JQ,
  );
  assertStringIncludes(metadata.purpose, "gh 2.45.0");
  assertArrayIncludes(metadata.captures, [
    "PR base SHA (base.sha, the comparison base)",
    "PR head SHA (head.sha)",
    "nullable head repository identity (null when the fork was deleted)",
    "nullable derived cross-repository flag (case-insensitively derived; null when the head repository is deleted)",
  ]);
  // The old `gh pr view --json ...` metadata shape is gone entirely.
  assertEquals(metadata.args.includes("view"), false);
});

Deno.test("the REST jq projection returns stable immutable facts with case-insensitive nullable fork identity", () => {
  // Mandatory immutable facts.
  for (const fact of ["number", "url", "base_repo", "base_sha", "head_sha"]) {
    assertStringIncludes(ZOO_PR_REST_METADATA_JQ, `${fact}:`);
  }
  // Nullable head repository identity and case-insensitive nullable
  // cross-repository derivation.
  assertStringIncludes(
    ZOO_PR_REST_METADATA_JQ,
    "head_repo:(.head.repo.full_name // null)",
  );
  assertStringIncludes(
    ZOO_PR_REST_METADATA_JQ,
    "cross_repo:(if .head.repo==null then null else",
  );
  assertStringIncludes(
    ZOO_PR_REST_METADATA_JQ,
    "ascii_downcase",
    "the cross-repository flag is derived case-insensitively",
  );
  // One line, no interpolation, no shell metacharacter risk.
  assertEquals(ZOO_PR_REST_METADATA_JQ.includes("\n"), false);
  assertEquals(ZOO_PR_REST_METADATA_JQ.includes("`"), false);
  assertEquals(ZOO_PR_REST_METADATA_JQ.includes("$("), false);
});

// ---------------------------------------------------------------------------
// 5. Continuation selection from verified facts
// ---------------------------------------------------------------------------

function exactLocalInput() {
  return {
    targetIdentityValid: true,
    localRepositoryMatchesApiBaseRepo: true,
    localHeadEqualsRestHead: true,
    forkMetadataCoherent: true,
    headRepositoryDeleted: false,
  };
}

Deno.test("the exact-local continuation requires every condition, not any subset", () => {
  assertEquals(selectZooPrEvidenceMode(exactLocalInput()), "pr-exact-local");
  assertEquals(
    selectZooPrContinuationPlan(exactLocalInput()).mode,
    "pr-exact-local",
  );
  for (
    const broken of [
      { ...exactLocalInput(), targetIdentityValid: false },
      { ...exactLocalInput(), localRepositoryMatchesApiBaseRepo: false },
      { ...exactLocalInput(), localHeadEqualsRestHead: false },
      { ...exactLocalInput(), forkMetadataCoherent: false },
      { ...exactLocalInput(), headRepositoryDeleted: true },
    ]
  ) {
    assertEquals(
      selectZooPrEvidenceMode(broken),
      "pr-remote-only",
      JSON.stringify(broken),
    );
    assertEquals(
      selectZooPrContinuationPlan(broken).mode,
      "pr-remote-only",
    );
  }
});

Deno.test("local-head/PR mismatch and foreign-repository PRs select the remote-only continuation and never local content", () => {
  assertEquals(
    selectZooPrEvidenceMode({
      ...exactLocalInput(),
      localHeadEqualsRestHead: false,
    }),
    "pr-remote-only",
  );
  assertEquals(
    selectZooPrEvidenceMode({
      ...exactLocalInput(),
      localRepositoryMatchesApiBaseRepo: false,
    }),
    "pr-remote-only",
  );
  const plan = selectZooPrContinuationPlan({
    ...exactLocalInput(),
    localRepositoryMatchesApiBaseRepo: false,
    localHeadEqualsRestHead: false,
  });
  assertEquals(plan.mode, "pr-remote-only");
  // The remote-only continuation executes only the bounded remote diff; no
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
    contentItems[0].args.slice(0, 2).join(" "),
    "pr diff",
    "gh pr diff <number> --repo <owner>/<repo> --color never is the single bounded remote evidence operation",
  );
});

Deno.test("zooPrContinuationInputFromFacts applies case-insensitive identity and exact head equality", () => {
  const metadata: ZooPrRestMetadata = {
    number: 42,
    url: "https://github.com/example/project/pull/42",
    baseRepo: "Example/Project",
    baseSha: "a".repeat(40),
    headSha: "b".repeat(40),
    headRepo: "Example/Project",
    crossRepository: false,
  };
  const input = zooPrContinuationInputFromFacts({
    metadata,
    targetMatch: "ok",
    localRepoNameWithOwner: "example/project",
    localHeadSha: "b".repeat(40),
  });
  assertEquals(input.targetIdentityValid, true);
  assertEquals(
    input.localRepositoryMatchesApiBaseRepo,
    true,
    "slug comparison must be case-insensitive",
  );
  assertEquals(input.localHeadEqualsRestHead, true);
  assertEquals(input.forkMetadataCoherent, true);
  assertEquals(input.headRepositoryDeleted, false);
  assertEquals(selectZooPrEvidenceMode(input), "pr-exact-local");
  // A different case in the local slug still matches; a different slug or
  // head does not.
  assertEquals(
    zooPrContinuationInputFromFacts({
      metadata,
      targetMatch: "ok",
      localRepoNameWithOwner: "EXAMPLE/PROJECT",
      localHeadSha: "b".repeat(40),
    }).localRepositoryMatchesApiBaseRepo,
    true,
  );
  assertEquals(
    zooPrContinuationInputFromFacts({
      metadata,
      targetMatch: "ok",
      localRepoNameWithOwner: "other/repo",
      localHeadSha: "b".repeat(40),
    }).localRepositoryMatchesApiBaseRepo,
    false,
  );
  assertEquals(
    zooPrContinuationInputFromFacts({
      metadata,
      targetMatch: "ok",
      localRepoNameWithOwner: "example/project",
      localHeadSha: "c".repeat(40),
    }).localHeadEqualsRestHead,
    false,
  );
  // Null local facts never match.
  assertEquals(
    zooPrContinuationInputFromFacts({
      metadata,
      targetMatch: "ok",
      localRepoNameWithOwner: null,
      localHeadSha: null,
    }).localRepositoryMatchesApiBaseRepo,
    false,
  );
  assertEquals(
    zooPrContinuationInputFromFacts({
      metadata,
      targetMatch: "ok",
      localRepoNameWithOwner: "example/project",
      localHeadSha: null,
    }).localHeadEqualsRestHead,
    false,
  );
  // A failed target validation forces remote-only.
  assertEquals(
    selectZooPrEvidenceMode(
      zooPrContinuationInputFromFacts({
        metadata,
        targetMatch: "target-mismatch",
        localRepoNameWithOwner: "example/project",
        localHeadSha: "b".repeat(40),
      }),
    ),
    "pr-remote-only",
  );
});

// ---------------------------------------------------------------------------
// 6. Nullable fork metadata coherence (deleted-fork case and matrix)
// ---------------------------------------------------------------------------

const PR_1425_REST_FIXTURE = {
  number: 1425,
  url: "https://github.com/Zoo-Code-Org/Zoo-Code/pull/1425",
  base_repo: "Zoo-Code-Org/Zoo-Code",
  base_sha: "49c3f5851f495bd89f082c5b962e930d9afc1fef",
  head_sha: "7a3e6f1640ea8ff1591d5d61c19fd2b65e07029c",
  head_repo: "Zoo-Code-Org/Zoo-Code",
  cross_repo: false,
};

const PR_1425_TARGET = {
  owner: "Zoo-Code-Org",
  repo: "Zoo-Code",
  number: "1425",
};

Deno.test("the PR #1425 REST fixture parses to canonical identity, base, and head facts", () => {
  const metadata: ZooPrRestMetadata | null = parseZooPrRestMetadata(
    PR_1425_REST_FIXTURE,
  );
  assertEquals(metadata, {
    number: 1425,
    url: "https://github.com/Zoo-Code-Org/Zoo-Code/pull/1425",
    baseRepo: "Zoo-Code-Org/Zoo-Code",
    baseSha: "49c3f5851f495bd89f082c5b962e930d9afc1fef",
    headSha: "7a3e6f1640ea8ff1591d5d61c19fd2b65e07029c",
    headRepo: "Zoo-Code-Org/Zoo-Code",
    crossRepository: false,
  });
  assertEquals(
    validateZooPrRestMetadataTarget(metadata!, PR_1425_TARGET),
    "ok",
  );
  assertEquals(
    classifyZooPrMetadataEvidence({
      requestSucceeded: true,
      parsed: metadata,
      targetMatch: "ok",
    }),
    "current",
  );
  // A same-repo PR derives cross-repository false, never true.
  assertEquals(metadata!.crossRepository, false);
});

Deno.test("nullable fork metadata coherence matrix: nulls together, consistent flags, and rejected combinations", () => {
  const base = "example/project";
  // Deleted fork: both null — coherent.
  assertEquals(
    zooForkMetadataIsCoherent({
      headRepo: null,
      crossRepository: null,
      baseRepo: base,
    }),
    true,
  );
  // Same repo (case-insensitive), cross false — coherent.
  assertEquals(
    zooForkMetadataIsCoherent({
      headRepo: "EXAMPLE/Project",
      crossRepository: false,
      baseRepo: base,
    }),
    true,
  );
  // Cross-repo fork, cross true — coherent.
  assertEquals(
    zooForkMetadataIsCoherent({
      headRepo: "fork/project",
      crossRepository: true,
      baseRepo: base,
    }),
    true,
  );
  // head_repo null with a present flag — incoherent.
  assertEquals(
    zooForkMetadataIsCoherent({
      headRepo: null,
      crossRepository: false,
      baseRepo: base,
    }),
    false,
  );
  assertEquals(
    zooForkMetadataIsCoherent({
      headRepo: null,
      crossRepository: true,
      baseRepo: base,
    }),
    false,
  );
  // head_repo present with a null flag — incoherent.
  assertEquals(
    zooForkMetadataIsCoherent({
      headRepo: "fork/project",
      crossRepository: null,
      baseRepo: base,
    }),
    false,
  );
  // Flag contradicting the case-insensitive slug comparison — incoherent.
  assertEquals(
    zooForkMetadataIsCoherent({
      headRepo: "example/project",
      crossRepository: true,
      baseRepo: base,
    }),
    false,
  );
  assertEquals(
    zooForkMetadataIsCoherent({
      headRepo: "other/project",
      crossRepository: false,
      baseRepo: base,
    }),
    false,
  );
});

Deno.test("inconsistent nullable combinations are rejected as incompatible metadata", () => {
  const valid = PR_1425_REST_FIXTURE;
  // head_repo/cross_repo must be null together and mutually consistent.
  for (
    const broken of [
      { ...valid, head_repo: null },
      { ...valid, cross_repo: null },
      { ...valid, head_repo: "Fork-Code-Org/Zoo-Code", cross_repo: false },
      { ...valid, head_repo: "Other/Repo", cross_repo: false },
      { ...valid, head_repo: "Zoo-Code-Org/Zoo-Code", cross_repo: true },
      { ...valid, head_repo: null, cross_repo: false },
      { ...valid, head_repo: null, cross_repo: true },
    ]
  ) {
    assertEquals(
      parseZooPrRestMetadata(broken),
      null,
      `incoherent metadata must be rejected: ${JSON.stringify(broken)}`,
    );
  }
  // A rejected parse with a successful request is incompatible evidence —
  // INCONCLUSIVE, never a mode selection.
  assertEquals(
    classifyZooPrMetadataEvidence({
      requestSucceeded: true,
      parsed: null,
      targetMatch: "ok",
    }),
    "incompatible",
  );
  // Deleted-fork nulls stay parseable and force remote-only.
  const deletedFork = parseZooPrRestMetadata({
    ...valid,
    head_repo: null,
    cross_repo: null,
  });
  assertEquals(deletedFork !== null, true);
  assertEquals(deletedFork!.headRepo, null);
  assertEquals(deletedFork!.crossRepository, null);
  assertEquals(
    deletedFork!.headSha,
    valid.head_sha,
    "the head SHA stays valid",
  );
  assertEquals(
    validateZooPrRestMetadataTarget(deletedFork!, PR_1425_TARGET),
    "ok",
  );
  assertEquals(
    selectZooPrEvidenceMode(
      zooPrContinuationInputFromFacts({
        metadata: deletedFork!,
        targetMatch: "ok",
        localRepoNameWithOwner: "zoo-code-org/zoo-code",
        localHeadSha: valid.head_sha,
      }),
    ),
    "pr-remote-only",
    "even a perfect local match is overridden by the deleted fork",
  );
});

Deno.test("missing or malformed mandatory REST facts make metadata unusable", () => {
  const valid = PR_1425_REST_FIXTURE;
  // Non-object payloads.
  assertEquals(parseZooPrRestMetadata(null), null);
  assertEquals(parseZooPrRestMetadata("nope"), null);
  assertEquals(parseZooPrRestMetadata(undefined), null);
  // Each mandatory field missing or invalid yields null.
  for (
    const broken of [
      { ...valid, number: 0 },
      { ...valid, number: 1.5 },
      { ...valid, number: "1425" },
      { ...valid, url: "http://github.com/Zoo-Code-Org/Zoo-Code/pull/1425" },
      { ...valid, url: "" },
      { ...valid, base_repo: "" },
      { ...valid, base_repo: null },
      { ...valid, base_sha: "49c3f58" },
      { ...valid, head_sha: "zzzz" },
      { ...valid, head_sha: null },
      { ...valid, head_repo: 42 },
      { ...valid, cross_repo: "no" },
    ]
  ) {
    assertEquals(
      parseZooPrRestMetadata(broken),
      null,
      JSON.stringify(broken),
    );
  }
});

// ---------------------------------------------------------------------------
// 7. Case-insensitive identity comparison
// ---------------------------------------------------------------------------

Deno.test("slugs and canonical PR URLs compare case-insensitively; numbers stay exact", () => {
  assertEquals(
    zooSlugEquals("Zoo-Code-Org/Zoo-Code", "zoo-code-org/zoo-code"),
    true,
  );
  assertEquals(zooSlugEquals("EXAMPLE/project", "example/PROJECT"), true);
  assertEquals(zooSlugEquals("example/project", "other/project"), false);
  assertEquals(zooSlugEquals("example/project", "example/projects"), false);
  assertEquals(
    zooCanonicalPrUrlMatches(
      "https://github.com/ZOO-CODE-ORG/ZOO-CODE/pull/1425",
      PR_1425_TARGET,
    ),
    true,
    "owner/repo in the canonical URL is case-insensitive",
  );
  assertEquals(
    zooCanonicalPrUrlMatches(PR_1425_REST_FIXTURE.url, {
      owner: "zoo-code-org",
      repo: "zoo-code",
      number: "1425",
    }),
    true,
  );
  // The number is exact: different or padded numbers never match.
  assertEquals(
    zooCanonicalPrUrlMatches(PR_1425_REST_FIXTURE.url, {
      ...PR_1425_TARGET,
      number: "1426",
    }),
    false,
  );
  assertEquals(
    zooCanonicalPrUrlMatches(
      "https://github.com/zoo-code-org/zoo-code/pull/01425",
      { ...PR_1425_TARGET, number: "1425" },
    ),
    false,
  );
  // Malformed URLs never match.
  for (
    const url of [
      "http://github.com/zoo-code-org/zoo-code/pull/1425",
      "https://github.com/zoo-code-org/zoo-code/issues/1425",
      "https://github.com/zoo-code-org/pull/1425",
      "not a url",
    ]
  ) {
    assertEquals(zooCanonicalPrUrlMatches(url, PR_1425_TARGET), false, url);
  }
});

Deno.test("metadata target validation is case-insensitive on slugs and exact on numbers, preserving the API canonical URL for reporting", () => {
  const metadata = parseZooPrRestMetadata(PR_1425_REST_FIXTURE)!;
  // Mixed-case target slugs validate against the API casing.
  assertEquals(
    validateZooPrRestMetadataTarget(metadata, {
      owner: "ZOO-CODE-ORG",
      repo: "ZOO-CODE",
      number: "1425",
    }),
    "ok",
  );
  assertEquals(
    validateZooPrRestMetadataTarget(metadata, {
      owner: "zoo-code-org",
      repo: "zoo-code",
      number: "1425",
    }),
    "ok",
  );
  // Same repository, wrong number.
  assertEquals(
    validateZooPrRestMetadataTarget(metadata, {
      ...PR_1425_TARGET,
      number: "1426",
    }),
    "target-mismatch",
  );
  // Same number, foreign repository.
  assertEquals(
    validateZooPrRestMetadataTarget(metadata, {
      owner: "other",
      repo: "project",
      number: "1425",
    }),
    "target-mismatch",
  );
  // A URL pointing somewhere else is a mismatch even with matching slugs.
  assertEquals(
    classifyZooPrMetadataEvidence({
      requestSucceeded: true,
      parsed: metadata,
      targetMatch: "target-mismatch",
    }),
    "incompatible",
  );
  // A failed request is unavailable, not incompatible and not failed CI.
  assertEquals(
    classifyZooPrMetadataEvidence({
      requestSucceeded: false,
      parsed: null,
      targetMatch: "ok",
    }),
    "unavailable",
  );
});

// ---------------------------------------------------------------------------
// 8. Required-check evidence: portable TSV parsing and the exact-head gate
// ---------------------------------------------------------------------------

const REQUIRED_CHECKS_FIXTURE = [
  "check-translations\tpass\t34s\thttps://example.test/jobs/1\t",
  "platform-unit-test (windows-latest)\tpass\t9m14s\thttps://example.test/jobs/2",
  "compile\tfail\t2m31s\thttps://example.test/jobs/3",
  "lint\tskipping\t0\t\tSkipped by path filter",
  "e2e-mock\tpending\t0m0s\t",
].join("\n");

Deno.test("the required-checks TSV parser handles names with spaces, empty URLs, remarks, and trailing tabs", () => {
  const checks = parseZooRequiredChecksOutput(REQUIRED_CHECKS_FIXTURE);
  assertEquals(
    checks,
    [
      {
        name: "check-translations",
        state: "pass",
        elapsed: "34s",
        url: "https://example.test/jobs/1",
        remark: null,
      },
      {
        name: "platform-unit-test (windows-latest)",
        state: "pass",
        elapsed: "9m14s",
        url: "https://example.test/jobs/2",
        remark: null,
      },
      {
        name: "compile",
        state: "fail",
        elapsed: "2m31s",
        url: "https://example.test/jobs/3",
        remark: null,
      },
      {
        name: "lint",
        state: "skipping",
        elapsed: "0",
        url: null,
        remark: "Skipped by path filter",
      },
      {
        name: "e2e-mock",
        state: "pending",
        elapsed: "0m0s",
        url: null,
        remark: null,
      },
    ] satisfies ZooRequiredCheckLine[],
  );
  // Empty output is an empty (not malformed) result.
  assertEquals(parseZooRequiredChecksOutput(""), []);
  assertEquals(parseZooRequiredChecksOutput("\n\n"), []);
});

Deno.test("only the literal fail state on a required check is a failure; other states and malformed output fail closed", () => {
  const checks = parseZooRequiredChecksOutput(REQUIRED_CHECKS_FIXTURE)!;
  assertEquals(zooRequiredChecksIndicateFailure(checks), true);
  assertEquals(
    zooRequiredChecksIndicateFailure(
      parseZooRequiredChecksOutput("a\tpass\t1s\tu")!,
    ),
    false,
  );
  assertEquals(
    zooRequiredChecksIndicateFailure(
      parseZooRequiredChecksOutput("a\tskipping\t1s\t")!,
    ),
    false,
    "skipped required checks never fail the review",
  );
  assertEquals(
    zooRequiredChecksIndicateFailure(
      parseZooRequiredChecksOutput("a\tpending\t0m0s\t")!,
    ),
    false,
    "pending required checks never fail the review",
  );
  // Unrecognized states are preserved but never fail a review.
  assertEquals(
    zooRequiredChecksIndicateFailure(
      parseZooRequiredChecksOutput("a\tcancelled\t1s\tu\tnote")!,
    ),
    false,
  );
  assertEquals(
    parseZooRequiredChecksOutput("a\tpass\t1s"),
    null,
    "fewer than four fields is an undocumented shape: fail closed",
  );
  assertEquals(ZOO_REQUIRED_CHECK_KNOWN_STATES, [
    "pass",
    "fail",
    "skipping",
    "pending",
  ]);
  // The item ties its failure evidence to the exact-head gate.
  const item = findItem(
    ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
    "pr-required-checks",
  );
  assertStringIncludes(
    item.condition ?? "",
    "headRefOid equals the captured REST head SHA immediately before this read",
    "required-check failure evidence must be exact-head-gated",
  );
  assertStringIncludes(
    item.condition ?? "",
    "tied to the captured REST head SHA only while that gate held",
  );
  assertStringIncludes(
    item.captures.join("\n"),
    "parsed by parseZooRequiredChecksOutput",
  );
});

// ---------------------------------------------------------------------------
// 9. Repository scoping for every gh call
// ---------------------------------------------------------------------------

Deno.test("every PR gh call is explicitly scoped to the target repository", () => {
  for (
    const plan of [
      ZOO_PR_SHARED_GATE_PLAN,
      ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
      ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN,
    ]
  ) {
    for (const item of plan.items) {
      if (item.program !== "gh") continue;
      // The local-identity item is intentionally ambient (it resolves the
      // authenticated local workspace); every PR-scoped call carries the
      // target explicitly.
      if (item.id === "pr-repo-identity") continue;
      const scoped = item.args.some((arg) =>
        arg.startsWith("repos/<owner>/<repo>/pulls/") ||
        (arg === "<owner>/<repo>" &&
          item.args[item.args.indexOf(arg) - 1] === "--repo")
      );
      assertEquals(
        scoped,
        true,
        `${plan.mode}/${item.id} must scope its gh call to the target repository`,
      );
      // Hostname pinning for gh api calls.
      if (item.args[0] === "api") {
        assertEquals(item.args[1], "--hostname");
        assertEquals(item.args[2], "github.com");
      }
    }
  }
  // Both diff items are uncolored so captured patch bytes are deterministic.
  const exactDiff = findItem(ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN, "pr-diff");
  const remoteDiff = findItem(
    ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN,
    "pr-remote-diff",
  );
  for (const diff of [exactDiff, remoteDiff]) {
    assertEquals(
      diff.args.slice(diff.args.indexOf("--color")).join(" "),
      "--color never",
      `${diff.id} must pass --color never (supported by gh 2.45.0)`,
    );
    assertEquals(diff.args.includes("--repo"), true);
  }
});

// ---------------------------------------------------------------------------
// 10. The optional CI/CodeRabbit bundle: conditional, enumerated, exact-head
// ---------------------------------------------------------------------------

Deno.test("the optional CI/CodeRabbit bundle is three enumerated exact-local items and never in the remote-only plan", () => {
  const optionalIds = ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN.items
    .filter((item) => item.optional === true)
    .map((item) => item.id);
  assertEquals(optionalIds, [
    "pr-check-rollup",
    "pr-required-checks",
    "pr-coderabbit-provenance",
  ]);
  assertEquals(
    zooPlanOptionalUnits(ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN),
    ZOO_PR_OPTIONAL_ACTION_CI_EVIDENCE_UNITS,
  );
  for (
    const plan of [
      ZOO_PR_SHARED_GATE_PLAN,
      ZOO_PR_REMOTE_ONLY_CONTINUATION_PLAN,
    ]
  ) {
    for (const id of optionalIds) {
      assertEquals(
        plan.items.some((item) => item.id === id),
        false,
        `${plan.mode} must not enumerate ${id}`,
      );
    }
  }
});

Deno.test("the check-rollup item is scoped, gated on the REST head SHA, and requires the full exact-local selection", () => {
  const rollup = findItem(
    ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
    "pr-check-rollup",
  );
  assertEquals(rollup.program, "gh");
  assertEquals(
    rollup.args.join(" "),
    `pr view <number> --repo <owner>/<repo> --json ${ZOO_CHECK_ROLLUP_JSON_FIELDS}`,
  );
  assertEquals(ZOO_CHECK_ROLLUP_JSON_FIELDS, "headRefOid,statusCheckRollup");
  assertEquals(rollup.unitCost, 1);
  assertEquals(rollup.optional, true);
  assertStringIncludes(rollup.condition ?? "", "headRefOid");
  // The conditional rollup explicitly requires successful target validation,
  // coherent metadata, matching local repo identity, and exact local/REST
  // head equality.
  for (
    const requirement of [
      "the shared gate validated the target",
      "the nullable fork metadata is coherent",
      "the local repository identity matches the API base repository identity",
      "the local HEAD SHA equals the REST head SHA",
    ]
  ) {
    assertStringIncludes(rollup.condition ?? "", requirement);
  }
  assertStringIncludes(
    rollup.condition ?? "",
    "never a CI failure",
    "a stale/mismatched rollup is stale evidence, never a CI failure",
  );
  assertStringIncludes(
    rollup.captures.join("\n"),
    "must equal the captured REST head SHA",
    "rollup entries require an exact-head match before being considered",
  );
});

Deno.test("the CodeRabbit provenance request is one bounded scoped request carrying all five provenance fields", () => {
  const item = findItem(
    ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
    "pr-coderabbit-provenance",
  );
  assertEquals(item.program, "gh");
  assertEquals(item.optional, true);
  assertEquals(item.unitCost, 1);
  assertEquals([...item.args], [...ZOO_PR_REVIEW_PROVENANCE_ARGS]);
  assertEquals(
    item.args[item.args.indexOf("--jq") + 1],
    ZOO_PR_REVIEW_PROVENANCE_JQ,
  );
  // Scoped by the endpoint path; one bounded first-page request.
  assertEquals(
    item.args.some((arg) =>
      arg === "repos/<owner>/<repo>/pulls/<number>/reviews"
    ),
    true,
  );
  assertStringIncludes(
    (item.condition ?? "") + item.purpose,
    "first page",
    "the provenance request must stay bounded to one first-page request",
  );
  assertStringIncludes(
    item.condition ?? "",
    "remain unattributed",
    "SHA-less comment artifacts stay unattributed",
  );
  // The jq projection exposes exactly the five provenance facts.
  for (
    const fact of [
      "id:",
      "author:",
      "author_type:",
      "associated_sha:",
      "submitted_at:",
      "url:",
    ]
  ) {
    assertStringIncludes(ZOO_PR_REVIEW_PROVENANCE_JQ, fact);
  }
  assertEquals(ZOO_PR_REVIEW_PROVENANCE_JQ.includes("\n"), false);
  assertEquals(ZOO_PR_REVIEW_PROVENANCE_JQ.includes("`"), false);
  assertEquals(ZOO_PR_REVIEW_PROVENANCE_JQ.includes("$("), false);
});

Deno.test("the provenance projection parser validates shape and keeps nullable fields nullable", () => {
  const entries = parseZooPrReviewProvenance([
    {
      id: 5125821091,
      author: "coderabbitai[bot]",
      author_type: "Bot",
      associated_sha: "7a3e6f1640ea8ff1591d5d61c19fd2b65e07029c",
      submitted_at: "2026-09-06T15:39:33Z",
      url:
        "https://github.com/Zoo-Code-Org/Zoo-Code/pull/1425#pullrequestreview-5125821091",
    },
    {
      id: 42,
      author: "someone",
      author_type: "User",
      associated_sha: null,
      submitted_at: null,
      url: null,
    },
  ]);
  assertEquals(entries, [
    {
      id: 5125821091,
      author: "coderabbitai[bot]",
      authorType: "Bot",
      associatedSha: "7a3e6f1640ea8ff1591d5d61c19fd2b65e07029c",
      submittedAt: "2026-09-06T15:39:33Z",
      url:
        "https://github.com/Zoo-Code-Org/Zoo-Code/pull/1425#pullrequestreview-5125821091",
    },
    {
      id: 42,
      author: "someone",
      authorType: "User",
      associatedSha: null,
      submittedAt: null,
      url: null,
    },
  ]);
  // An empty page is a valid (empty) result, not a shape violation.
  assertEquals(parseZooPrReviewProvenance([]), []);
  // Shape violations fail closed.
  for (
    const broken of [
      null,
      "nope",
      [{
        id: 0,
        author: null,
        author_type: null,
        associated_sha: null,
        submitted_at: null,
        url: null,
      }],
      [{
        id: "x",
        author: null,
        author_type: null,
        associated_sha: null,
        submitted_at: null,
        url: null,
      }],
      [{
        id: 1,
        author: "",
        author_type: null,
        associated_sha: null,
        submitted_at: null,
        url: null,
      }],
      [{
        id: 1,
        author: null,
        author_type: 3,
        associated_sha: null,
        submitted_at: null,
        url: null,
      }],
      [{
        id: 1,
        author: null,
        author_type: null,
        associated_sha: 7,
        submitted_at: null,
        url: null,
      }],
      [{
        id: 1,
        author: null,
        author_type: null,
        associated_sha: null,
        submitted_at: [],
        url: null,
      }],
      [{
        id: 1,
        author: null,
        author_type: null,
        associated_sha: null,
        submitted_at: null,
        url: true,
      }],
    ]
  ) {
    assertEquals(
      parseZooPrReviewProvenance(broken),
      null,
      JSON.stringify(broken),
    );
  }
});

// ---------------------------------------------------------------------------
// 11. Dirty fingerprint coverage, including untracked-only changes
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
// 12. CodeRabbit provenance: stale and unattributed are never inferred from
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
// 13. CI ownership: discovery-based, no universal list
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
// 14. Verdict semantics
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

Deno.test("a deterministic targeted-validation failure is FAIL, not a pass", () => {
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({ validationRan: true, validationPassed: false }),
    ),
    "FAIL",
  );
  // The validation failure outranks escalation judgment and metadata
  // unavailability: it is a decisive local fact.
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({
        validationRan: true,
        validationPassed: false,
        materialUncertainty: true,
      }),
    ),
    "FAIL",
  );
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({
        validationRan: true,
        validationPassed: false,
        metadataEvidenceUnavailable: true,
      }),
    ),
    "FAIL",
  );
  // But evidence insufficiency still dominates everything.
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({
        validationRan: true,
        validationPassed: false,
        evidenceSupportsDecision: false,
      }),
    ),
    "INCONCLUSIVE",
  );
});

Deno.test("an explicit current required-check failure at the captured exact SHA fails, and only that", () => {
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({ requiredCheckFailedAtSnapshotSha: true }),
    ),
    "FAIL",
  );
  // Cancelled/skipped/neutral/superseded and non-required checks are simply
  // not this flag: without it they never auto-fail.
  assertEquals(
    decideZooReviewVerdict(baseDecision()),
    "REVIEW-ONLY PASS",
  );
  // A green run of everything else with the flag unset stays a pass.
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({
        validationRan: true,
        validationPassed: true,
        requiredCheckFailedAtSnapshotSha: false,
      }),
    ),
    "VALIDATED PASS",
  );
  // Findings still outrank the check failure (both are FAIL anyway).
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({
        requiredCheckFailedAtSnapshotSha: true,
        actionableFindings: 1,
      }),
    ),
    "FAIL",
  );
});

Deno.test("metadata incompatibility or unavailability is INCONCLUSIVE, never a CI failure", () => {
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({ metadataEvidenceUnavailable: true }),
    ),
    "INCONCLUSIVE",
  );
  // Even a green validation cannot rescue unusable PR metadata evidence.
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({
        metadataEvidenceUnavailable: true,
        validationRan: true,
        validationPassed: true,
      }),
    ),
    "INCONCLUSIVE",
  );
  // It dominates a required-check flag: without trusted metadata the
  // required-check evidence cannot be bound to the captured SHA at all.
  assertEquals(
    decideZooReviewVerdict(
      baseDecision({
        metadataEvidenceUnavailable: true,
        requiredCheckFailedAtSnapshotSha: true,
      }),
    ),
    "INCONCLUSIVE",
  );
  // Branch-mode reviews never set the flag and are unaffected.
  assertEquals(
    decideZooReviewVerdict(baseDecision({})),
    "REVIEW-ONLY PASS",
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
// 15. Rendering: deterministic shell quoting, enumerated instructions
// ---------------------------------------------------------------------------

Deno.test("shellQuoteZooArgument is deterministic POSIX single-quoting with embedded-quote handling", () => {
  assertEquals(shellQuoteZooArgument("simple"), "'simple'");
  assertEquals(shellQuoteZooArgument(""), "''");
  assertEquals(shellQuoteZooArgument("it's"), `'it'\\''s'`);
  assertEquals(
    shellQuoteZooArgument("x'; rm -rf /"),
    `'x'\\''; rm -rf /'`,
  );
  assertEquals(
    shellQuoteZooArgument("a b  c"),
    "'a b  c'",
    "spaces never split an argument",
  );
  // Deterministic: same input, same output bytes.
  assertEquals(
    shellQuoteZooArgument("it's"),
    shellQuoteZooArgument("it's"),
  );
});

Deno.test("rendered plans quote every argument so the jq projections stay one argument", () => {
  const metadata = findItem(ZOO_PR_SHARED_GATE_PLAN, "pr-rest-metadata");
  const expectedCommand = `gh ${
    metadata.args.map(shellQuoteZooArgument).join(" ")
  }`;
  assertEquals(
    renderZooEvidencePlan(ZOO_PR_SHARED_GATE_PLAN).includes(expectedCommand),
    true,
  );
  // Each jq expression appears exactly once, fully inside one pair of quotes.
  const gateRendered = renderZooEvidencePlan(ZOO_PR_SHARED_GATE_PLAN);
  assertEquals(
    gateRendered.split(`'${ZOO_PR_REST_METADATA_JQ}'`).length - 1,
    1,
  );
  const provenance = findItem(
    ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
    "pr-coderabbit-provenance",
  );
  const exactRendered = renderZooEvidencePlan(
    ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
  );
  assertEquals(
    exactRendered.split(`'${ZOO_PR_REVIEW_PROVENANCE_JQ}'`).length - 1,
    1,
  );
  // Every rendered command line quotes each argument; nothing relies on
  // unsafe space-joining.
  for (
    const plan of [
      ZOO_PR_SHARED_GATE_PLAN,
      ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
    ]
  ) {
    for (const line of renderZooEvidencePlan(plan).split("\n")) {
      const command = line.match(/`<id=[^>]+>` `([^`]+)`/);
      if (!command) continue;
      assertEquals(
        command[1].includes("'"),
        true,
        `rendered command must use explicit quoting: ${command[1]}`,
      );
    }
  }
  // The scoped diff, rollup, required-checks, and provenance render with
  // their flags quoted too.
  assertStringIncludes(
    exactRendered,
    `gh 'pr' 'diff' '<number>' '--repo' '<owner>/<repo>' '--color' 'never'`,
  );
  assertStringIncludes(
    exactRendered,
    `gh 'pr' 'view' '<number>' '--repo' '<owner>/<repo>' '--json' '${ZOO_CHECK_ROLLUP_JSON_FIELDS}'`,
  );
  assertStringIncludes(
    exactRendered,
    `gh 'pr' 'checks' '<number>' '--repo' '<owner>/<repo>' '--required'`,
  );
  assertStringIncludes(
    exactRendered,
    provenance.args.map(shellQuoteZooArgument).join(" "),
  );
  // The branch plan renders through the same quoting.
  const branchRendered = renderZooEvidencePlan(ZOO_BRANCH_EVIDENCE_PLAN);
  assertStringIncludes(branchRendered, "git 'rev-parse' 'HEAD'");
  assertStringIncludes(branchRendered, "git 'diff' '--cached'");
});

Deno.test("rendered plans are enumerated, mark optional items, name each command, and state the budget", () => {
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
    assertEquals(
      lineMarkers(rendered, item.id).every((line) =>
        !line.includes("Optional item.")
      ),
      true,
      `${item.id} is mandatory: no optional marker`,
    );
  }
  // Optional items carry the explicit optional marker.
  const exactRendered = renderZooEvidencePlan(
    ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
  );
  for (
    const id of [
      "pr-check-rollup",
      "pr-required-checks",
      "pr-coderabbit-provenance",
    ]
  ) {
    const optionalLines = lineMarkers(exactRendered, id);
    assertEquals(optionalLines.length, 1, id);
    assertStringIncludes(optionalLines[0], "Optional item.");
  }
  const mandatoryItem = findItem(
    ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN,
    "pr-diff",
  );
  assertEquals(
    lineMarkers(exactRendered, mandatoryItem.id)[0].includes("Optional item."),
    false,
  );
  const budget = renderZooEvidenceBudget(ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN);
  assertStringIncludes(
    budget,
    `Planned evidence units: ${
      zooEvidencePlanUnits(ZOO_PR_EXACT_LOCAL_CONTINUATION_PLAN)
    }`,
  );
  assertStringIncludes(
    budget,
    `at most ${MAX_ZOO_REVIEW_EVIDENCE_UNITS}`,
  );
});

function lineMarkers(rendered: string, id: string): string[] {
  return rendered.split("\n").filter((line) => line.includes(`<id=${id}>`));
}
