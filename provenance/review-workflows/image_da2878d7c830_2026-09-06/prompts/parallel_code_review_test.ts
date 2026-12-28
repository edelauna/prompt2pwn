import { assertEquals, assertFalse, assertStringIncludes } from "@std/assert";
import { buildParallelCodeReviewPrompt } from "./parallel_code_review.ts";

const prompts = {
  branch: buildParallelCodeReviewPrompt({
    base: "origin/main",
    goal: "Review file persistence safely",
  }),
  pr: buildParallelCodeReviewPrompt({
    target: "https://github.com/example/project/pull/42",
    goal: "Review file persistence safely",
  }),
};

function countOccurrences(value: string, needle: string): number {
  return value.split(needle).length - 1;
}

function section(value: string, start: string, end: string): string {
  const startIndex = value.indexOf(start);
  const endIndex = value.indexOf(end, startIndex + start.length);
  if (startIndex < 0 || endIndex < 0) {
    throw new Error(`Missing section boundary: ${start} → ${end}`);
  }
  return value.slice(startIndex, endIndex);
}

const persistenceBriefApplicability =
  "Require `implementation-persistence-brief: required` for production file-backed durable history/state when behavior involves meaningful concurrency or sibling writers, retry/recovery (including production hydration/recovery), durable migration or destructive cleanup, persisted/local consistency, or a safe-write/durability protocol, regardless of whether a DB or queue is involved. Exclude only uncomplicated non-workflow single writes with none of those risks and no pending intent/approval, idempotency/outbox, generation/version authority, or similar durable protocol.";

const persistenceContracts = [
  "authoritative artifact, acknowledged-update point, durability boundary, and platform/filesystem assumptions",
  "conforming same-filesystem atomic replacement keeps the destination visible",
  "crash durability is a separate data/metadata synchronization concern",
  "prevent lost acknowledged updates and stale-base overwrite with an appropriate concurrency strategy",
  "fresh protected reread+merge, generation/version CAS, conditional writes, serialization, and append-only/commutative designs are examples",
  "retry only proven transient, retry-safe cases on an appropriate bounded schedule",
  "add jitter only when correlated contenders or load are plausible",
  "without requiring identical mechanics",
  "exact local=persisted equality only when local state is an authoritative mirror or later write seed",
  "delete legacy data only after verified durable inclusion in canonical state",
  "make outcomes diagnosable with convention-appropriate telemetry based on operator action",
  "named strategy, documented default, type, or centralized domain operation",
  "consolidate logic only where a coherent abstraction reduces semantic drift",
];

const routingAndTraceContracts = [
  "file-backed durable state/history, safe-write temp+replace/rename, durable legacy-file migration/removal",
  "changed production file persistence/concurrency, retry/recovery, migration/destructive cleanup, persisted/local consistency, sibling writer, or safe-write/durability protocol even when no tests changed",
  "durable migration/removal/deferred/degraded outcomes changed",
  "meaningful file-backed concurrency or sibling writers, an actual replace/rename protocol race",
  "regardless of whether a DB or queue is involved",
  "all relevant readers/writers, safe-write/durability helpers, concurrency boundaries, migration/removal paths",
  "all reachable reader/writer/sibling callers, handlers, workers, recovery paths, and material adapters/entry points",
  "actual safe-write/replace phases and visibility semantics; data/metadata durability boundary",
  "production files, symbols, callers, and control flow",
  "every sibling path's declared invariants, lost-update prevention, the documented persisted/local consistency contract",
  "verified durable migration inclusion before deletion plus diagnosable outcomes",
];

const productionTestContracts = [
  "Use the lowest practical boundary",
  "a real temporary filesystem when OS/filesystem semantics are material",
  "deterministic scheduling, fakes, or fault injection for rare interleavings and crash points",
  "adapter contract coverage when adapter behavior matters",
  "real in-memory owner or production entry point only when ownership or wiring is part of the risk",
  "externally observable outcomes",
];

const existingGuardrailContracts = [
  "Prevent stale-base lost updates using a strategy appropriate to the repository",
  "Map every model variable/action/invariant/assumption to production fields",
  "require risk-capable evidence against the production implementation, not only a clean formal model or mocked transition function",
  "Reachability check (mandatory whenever a finding recommends a specific mechanism",
];

for (const [mode, prompt] of Object.entries(prompts)) {
  Deno.test(`${mode} prompt places mode-specific steps in execution order`, () => {
    const step7 = prompt.indexOf("## Step 7: Prepare verdict and write cache");
    const step8 = prompt.indexOf("## Step 8: Restore workspace");
    const step9 = prompt.indexOf("## Step 9: Render report and follow-up");

    if (mode === "pr") {
      assertEquals(step7 < step8 && step8 < step9, true);
    } else {
      assertEquals(step7 < step9, true);
      assertEquals(step8, -1);
    }
  });

  Deno.test(`${mode} prompt keeps persistence clauses in intended sections`, () => {
    const stateSurface = section(
      prompt,
      "### 1.5a — Diff classification",
      "### 1.5b — Reviewer routing table",
    );
    assertStringIncludes(
      stateSurface,
      "file-backed durable state/history, safe-write temp+replace/rename",
    );

    const routingAndGates = section(
      prompt,
      "### 1.5b — Reviewer routing table",
      "### 1.5c — Invariant brief",
    );
    assertStringIncludes(
      routingAndGates,
      "changed production file persistence/concurrency, retry/recovery, migration/destructive cleanup, persisted/local consistency, sibling writer, or safe-write/durability protocol even when no tests changed",
    );
    assertStringIncludes(routingAndGates, persistenceBriefApplicability);

    const persona = section(
      prompt,
      "### state-mutation-safety",
      "### mutation-resistance",
    );
    assertStringIncludes(
      persona,
      "inspect the actual helper and protocol before claiming a replace/rename visibility gap",
    );

    const persistenceBrief = section(
      prompt,
      "### 1.5h — Implementation correspondence and persistence-authority brief",
      "## Step 2: Confirm reviewer set",
    );
    assertStringIncludes(
      persistenceBrief,
      "all reachable reader/writer/sibling callers, handlers, workers, recovery paths, and material adapters/entry points",
    );

    const skeptic = section(
      prompt,
      "## Step 4: Skeptic validation pass",
      "## Step 5: Collect, cross-reference, and deduplicate",
    );
    assertStringIncludes(
      skeptic,
      "Incomplete persistent-workflow authority/correspondence",
    );

    const completeness = section(
      prompt,
      "## Step 5.5: Completeness critic",
      "## Step 6: Output the consolidated report",
    );
    assertStringIncludes(
      completeness,
      "Use a real temporary filesystem only when OS/filesystem semantics are material",
    );
  });

  Deno.test(`${mode} prompt mirrors an unambiguous persistence gate`, () => {
    assertEquals(countOccurrences(prompt, persistenceBriefApplicability), 2);
    assertStringIncludes(
      section(
        prompt,
        "## Guardrails",
        "## Best-practice rationale",
      ),
      persistenceBriefApplicability,
    );
  });

  Deno.test(`${mode} prompt includes file-persistence review contracts`, () => {
    for (
      const clause of [
        ...persistenceContracts,
        ...routingAndTraceContracts,
        ...productionTestContracts,
        ...existingGuardrailContracts,
      ]
    ) {
      assertStringIncludes(prompt, clause, `Missing contract: ${clause}`);
    }
  });

  Deno.test(`${mode} prompt retains outcome-oriented migration observability`, () => {
    assertStringIncludes(
      prompt,
      "Durable migration/removal success, degraded/deferred handling, and terminal failure must be diagnosable using repository conventions",
    );
    assertStringIncludes(
      prompt,
      "info/warn/error logs are examples, not mandated levels or mechanisms",
    );
  });

  Deno.test(`${mode} prompt removes universal persistence mechanisms`, () => {
    const obsoleteUniversalClauses = [
      "bounded randomized delay/attempts",
      "transient destination-missing read window",
      "merge uses a fresh protected durable base",
      "post-save local/in-memory state exactly equals",
      "same concurrency-safe merge semantics",
      "must emit a repository-conventional info event",
      "must emit warn",
      "explicit at the API boundary",
      "only when there are 2+ call sites",
      "only if two+ call sites",
      "tests through production entry points with a real filesystem",
      "real caller-owned in-memory owner/cache",
    ];
    for (const clause of obsoleteUniversalClauses) {
      assertFalse(
        prompt.includes(clause),
        `Obsolete mandate remains: ${clause}`,
      );
    }
  });

  Deno.test(`${mode} prompt does not duplicate reviewers or persistence brief`, () => {
    const reviewerNames = [
      "code-clarity",
      "correctness-contract",
      "security-privacy",
      "scope-drift",
      "best-practices",
      "performance",
      "test-quality",
      "documentation",
      "dead-code",
      "llm-security",
      "history-regression",
      "observability",
      "state-mutation-safety",
      "mutation-resistance",
      "scope-and-structure",
    ];

    for (const reviewer of reviewerNames) {
      assertEquals(
        countOccurrences(prompt, `### ${reviewer}\n`),
        1,
        `Reviewer section duplicated: ${reviewer}`,
      );
    }
    assertEquals(countOccurrences(prompt, "Persona:"), reviewerNames.length);
    assertEquals(
      countOccurrences(
        prompt,
        "### 1.5h — Implementation correspondence and persistence-authority brief",
      ),
      1,
    );
  });
}
