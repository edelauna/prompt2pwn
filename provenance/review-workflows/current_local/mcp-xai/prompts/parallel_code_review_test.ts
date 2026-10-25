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
      prompt.slice(prompt.indexOf("## Guardrails")),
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

  Deno.test(`${mode} prompt tags changed data and routes it to the intended reviewers`, () => {
    const classification = section(
      prompt,
      "### 1.5a — Diff classification",
      "### 1.5b — Reviewer routing table",
    );
    assertStringIncludes(classification, "| \`changed-data-contract\` |");
    assertStringIncludes(
      classification,
      "metadata, schemas, capability flags, registries, configuration, serialized fields, enum or discriminant values, defaults, or adapter mappings",
    );

    const routing = section(
      prompt,
      "### 1.5b — Reviewer routing table",
      "Produce this routing table",
    );
    assertStringIncludes(
      routing,
      "| correctness-contract | \`correctness-contract\` is tagged, OR \`changed-data-contract\` is tagged,",
    );
    assertStringIncludes(
      routing,
      "| test-quality | \`changed-data-contract\` tagged,",
    );
    assertStringIncludes(
      routing,
      "mandatory for changed lifecycle-control tests and changed \`changed-data-contract\` tests",
    );
  });

  Deno.test(`${mode} prompt places the changed-data brief in triage with every contract column`, () => {
    assertEquals(
      countOccurrences(
        prompt,
        "### 1.5i — Changed-data producer-consumer contract brief",
      ),
      1,
    );
    assertEquals(countOccurrences(prompt, "Step 1.5i"), 6);
    const brief = section(
      prompt,
      "### 1.5i — Changed-data producer-consumer contract brief",
      "## Step 2: Confirm reviewer set",
    );
    for (
      const column of [
        "| Contract ID |",
        "Producer and field |",
        "Invariant |",
        "Semantic sibling |",
        "Production consumers |",
        "Controlled behavior |",
        "Missing or invalid behavior |",
        "Recovery or default path |",
        "Test evidence class |",
        "GAP |",
      ]
    ) {
      assertStringIncludes(brief, column, `Missing column: ${column}`);
    }
    assertStringIncludes(
      brief,
      "absent, false, zero, null, stale, or malformed",
    );
    assertStringIncludes(
      brief,
      "one of: production-data path, consumer contract, synthetic fixture, mock interaction, external documentation",
    );
    assertStringIncludes(brief, "cannot prove production metadata wiring");
    assertStringIncludes(
      brief,
      "no class requires customer data or live traffic",
    );
    assertStringIncludes(brief, "justify the choice");
    assertStringIncludes(
      brief,
      "Pass this brief verbatim to correctness-contract, test-quality, and, when it fires, mutation-resistance, plus the skeptic validator and the completeness critic; no other reviewer receives it.",
    );
  });

  Deno.test(`${mode} prompt propagates the changed-data brief only to its five tasks`, () => {
    assertEquals(countOccurrences(prompt, "changed-data contract brief"), 4);
    const launch = section(
      prompt,
      "## Step 3: Launch reviewers in parallel",
      "## Step 3.5: State-mutation framing loop",
    );
    assertStringIncludes(
      launch,
      "include the Step 1.5i changed-data contract brief verbatim for correctness-contract, test-quality, and, when it fires, mutation-resistance",
    );
    assertStringIncludes(launch, "no other reviewer receives or may demand it");

    const framing = section(
      prompt,
      "## Step 3.5: State-mutation framing loop",
      "\n---\n",
    );
    assertFalse(framing.includes("changed-data"));

    const skeptic = section(
      prompt,
      "## Step 4: Skeptic validation pass",
      "## Step 5: Collect, cross-reference, and deduplicate",
    );
    assertStringIncludes(
      skeptic,
      "also pass the Step 1.5i changed-data contract brief verbatim",
    );

    const critic = section(
      prompt,
      "## Step 5.5: Completeness critic",
      "## Step 6: Output the consolidated report",
    );
    assertStringIncludes(
      critic,
      "The Step 1.5i changed-data contract brief when \`changed-data-contract\` is tagged",
    );
  });

  Deno.test(`${mode} prompt strengthens correctness-contract and test-quality for changed data`, () => {
    const correctness = section(
      prompt,
      "### correctness-contract",
      "### security-privacy",
    );
    assertStringIncludes(correctness, "trace every Contract ID row");
    assertStringIncludes(correctness, "verify semantic-sibling parity");
    assertStringIncludes(
      correctness,
      "absent, false, zero, null, stale, malformed, and defaulted values",
    );

    const testQuality = section(
      prompt,
      "### test-quality",
      "### documentation",
    );
    for (
      const evidenceClass of [
        "\`production-data path\`",
        "\`consumer contract\`",
        "\`synthetic fixture\`",
        "\`mock interaction\`",
        "\`external documentation\`",
      ]
    ) {
      assertStringIncludes(testQuality, evidenceClass);
    }
    assertStringIncludes(
      testQuality,
      "neither proves production metadata wiring",
    );
    assertStringIncludes(
      testQuality,
      "No class requires customer data or live traffic",
    );
  });

  Deno.test(`${mode} prompt adds mutation patterns that expose changed-data gaps`, () => {
    const mutation = section(
      prompt,
      "### mutation-resistance",
      "### scope-and-structure",
    );
    assertStringIncludes(mutation, "15-pattern weak-assertion taxonomy");
    assertStringIncludes(mutation, "(14) synthetic source substitution");
    assertStringIncludes(mutation, "(15) representative-only matrix");
    assertStringIncludes(
      mutation,
      "absent, false, zero, null, stale, malformed, or defaulted variants",
    );
    assertStringIncludes(
      mutation,
      "an expected value copied from the implementation's output is tautological and proves nothing",
    );
  });

  Deno.test(`${mode} prompt extends finding evidence with changed-data fields`, () => {
    const outputContract = section(
      prompt,
      "8. **Output contract**",
      "## Step 3.5: State-mutation framing loop",
    );
    for (
      const field of [
        "\`contract_id\`",
        "\`contract_trace\`",
        "\`sibling_evidence\`",
        "\`test_evidence_class\`",
        "\`uncovered_mutation\`",
      ]
    ) {
      assertStringIncludes(outputContract, field);
    }
  });

  Deno.test(`${mode} prompt adds skeptic rejections for changed-data evidence`, () => {
    const skeptic = section(
      prompt,
      "## Step 4: Skeptic validation pass",
      "## Step 5: Collect, cross-reference, and deduplicate",
    );
    for (
      const rule of [
        "**Incomplete changed-data contract trace**",
        "**Unjustified sibling selection**",
        "**Synthetic evidence inflation**",
        "**Unsuitable harness for the contract**",
        "**Incomplete value matrix**",
        "**Omitted fallback branch**",
        "**Documentation-only local claim**",
      ]
    ) {
      assertStringIncludes(skeptic, rule);
    }
  });

  Deno.test(`${mode} prompt deduplicates and gates changed-data findings by row`, () => {
    const dedup = section(
      prompt,
      "## Step 5: Collect, cross-reference, and deduplicate",
      "## Step 5.5: Completeness critic",
    );
    assertStringIncludes(
      dedup,
      "share the same Contract ID plus the same violated invariant and observable effect",
    );
    assertStringIncludes(
      dedup,
      "preserves every producer and consumer location",
    );

    const critic = section(
      prompt,
      "## Step 5.5: Completeness critic",
      "## Step 6: Output the consolidated report",
    );
    assertStringIncludes(critic, "row-level completeness gate");
    assertStringIncludes(critic, "finding, covered, or GAP");

    const report = section(
      prompt,
      "## Step 6: Output the consolidated report",
      "Omit empty severity sections",
    );
    for (
      const line of [
        "_Contract ID: <stable ID; changed-data findings only>_",
        "_Contract trace:",
        "_Sibling evidence:",
        "_Test evidence class:",
        "_Uncovered mutation:",
      ]
    ) {
      assertStringIncludes(report, line);
    }
    const audit = section(
      prompt,
      "## Audit trail",
      "Omit empty severity sections",
    );
    assertStringIncludes(
      audit,
      "**Changed-data correspondence:** complete | incomplete | not applicable",
    );
  });

  Deno.test(`${mode} prompt keeps changed-data guardrails free of live-service demands and historical names`, () => {
    const guardrails = prompt.slice(prompt.indexOf("## Guardrails"));
    assertStringIncludes(
      guardrails,
      "pass the changed-data brief verbatim only to correctness-contract, test-quality, mutation-resistance, the skeptic validator, and the completeness critic",
    );
    assertStringIncludes(
      guardrails,
      "never requires live services, production traffic, or customer data",
    );
    assertStringIncludes(
      guardrails,
      "Documented platform differences between siblings count as parity",
    );
    assertStringIncludes(
      guardrails,
      "Do not accept passing tests as complete semantic evidence",
    );

    const historicalTerms = [
      "claude-2",
      "claude-3",
      "claude-opus",
      "claude-sonnet",
      "gpt-3.5",
      "gpt-4",
      "gpt-5",
      "o1-preview",
      "gemini-1",
      "gemini-2",
      "llama-2",
      "llama-3",
    ];
    for (const historical of historicalTerms) {
      assertFalse(
        prompt.includes(historical),
        `Historical provider term present: ${historical}`,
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

  // Construction checks of the rendered instructions below: they verify
  // prompt content and routing, never model behavior.

  Deno.test(`${mode} prompt tags prompt-behavior and routes it without dropping existing triggers`, () => {
    const classification = section(
      prompt,
      "### 1.5a — Diff classification",
      "### 1.5b — Reviewer routing table",
    );
    assertStringIncludes(classification, "| \`prompt-behavior\` |");
    assertStringIncludes(
      classification,
      "changes executable model instructions",
    );
    assertStringIncludes(
      classification,
      "reliability, safety, tool use, cost, or latency",
    );

    const routing = section(
      prompt,
      "### 1.5b — Reviewer routing table",
      "Produce this routing table",
    );
    const rowFor = (reviewer: string) =>
      routing.split("\n").find((line) => line.startsWith(`| ${reviewer} |`)) ??
        "";
    assertStringIncludes(
      rowFor("correctness-contract"),
      "\`changed-data-contract\` is tagged, OR \`prompt-behavior\` is tagged",
    );
    assertStringIncludes(
      rowFor("test-quality"),
      "\`changed-data-contract\` tagged, OR \`prompt-behavior\` tagged",
    );
    assertStringIncludes(rowFor("test-quality"), "\`tests\` tagged");
    const performanceRow = rowFor("performance");
    assertStringIncludes(performanceRow, "\`perf\` surface tagged");
    assertStringIncludes(
      performanceRow,
      "only when the change touches a relevant cost or latency surface",
    );
  });

  Deno.test(`${mode} prompt renders the triggered prompt-change checklist near the changed-data brief`, () => {
    assertEquals(
      countOccurrences(prompt, "### 1.5j — Triggered prompt-change checklist"),
      1,
    );
    const brief = section(
      prompt,
      "### 1.5j — Triggered prompt-change checklist",
      "## Step 2: Confirm reviewer set",
    );
    for (
      const row of [
        "| Claim |",
        "| Path |",
        "| Evidence |",
        "| Gate |",
        "| Cost |",
      ]
    ) {
      assertStringIncludes(brief, row);
    }
    for (
      const stage of [
        "construction/delivery",
        "model output",
        "validation",
        "normalization",
        "fallback",
        "final result",
        "mistake/accounting",
      ]
    ) {
      assertStringIncludes(brief, stage);
    }
    assertStringIncludes(
      brief,
      "Verified spelling, format, or example corrections with unchanged meaning",
    );
    assertStringIncludes(brief, "Construction tests do not prove compliance");
    assertStringIncludes(
      brief,
      "runtime fixtures do not prove prevention rates",
    );
    assertStringIncludes(brief, "Do not duplicate changed-data rows");
    assertFalse(brief.includes("| Contract ID |"));
    assertStringIncludes(brief, "total task metrics");
    assertStringIncludes(brief, "Never invent measurements");
    assertStringIncludes(
      brief,
      "never require live services for harmless wording",
    );
    assertStringIncludes(
      brief,
      "only the applicable rows and their source locations",
    );
  });

  Deno.test(`${mode} prompt gives prompt-behavior duties to distinct reviewers`, () => {
    const correctness = section(
      prompt,
      "### correctness-contract",
      "### security-privacy",
    );
    assertStringIncludes(correctness, "**Prompt-behavior duty:**");
    assertStringIncludes(correctness, "runtime recovery and final accounting");
    assertStringIncludes(
      correctness,
      "a wording restatement that changes no behavior is not a finding",
    );

    const testQuality = section(
      prompt,
      "### test-quality",
      "### documentation",
    );
    assertStringIncludes(
      testQuality,
      "evidence level and harness for every triggered checklist item",
    );
    assertStringIncludes(
      testQuality,
      "comparative model evaluation supports it",
    );

    const mutation = section(
      prompt,
      "### mutation-resistance",
      "### scope-and-structure",
    );
    assertStringIncludes(
      mutation,
      "only to assertions covering the changed instructions or claims",
    );

    const performance = section(prompt, "### performance", "### test-quality");
    assertStringIncludes(performance, "net total-task cost");
    assertStringIncludes(
      performance,
      "extra input/output tokens, recovery, retries, failures, and tool calls",
    );
    assertStringIncludes(performance, "exact prefix reuse and measured usage");

    const llmSecurity = section(
      prompt,
      "### llm-security",
      "### history-regression",
    );
    assertStringIncludes(
      llmSecurity,
      "keeps full responsibility for trust and control risks",
    );
  });

  Deno.test(`${mode} prompt propagates checklist rows inside bounded slices and keeps the parent trace as navigation`, () => {
    const slicing = section(
      prompt,
      "### 1.5f — Per-reviewer diff slicing",
      "### 1.5g — Lifecycle contract brief",
    );
    assertStringIncludes(
      slicing,
      "only the changed instruction/claim hunks and their source locations",
    );
    assertStringIncludes(
      slicing,
      "Step 1.5j checklist rows travel inside these slices",
    );

    const launch = section(
      prompt,
      "## Step 3: Launch reviewers in parallel",
      "## Step 3.5: State-mutation framing loop",
    );
    assertStringIncludes(launch, "**Prompt-change checklist propagation**");
    assertStringIncludes(launch, "Step 1.5j checklist rows");
    assertStringIncludes(launch, "navigation, not proof");
  });

  Deno.test(`${mode} prompt adds prompt-change skeptic rejections and completeness dispositions`, () => {
    const skeptic = section(
      prompt,
      "## Step 4: Skeptic validation pass",
      "## Step 5: Collect, cross-reference, and deduplicate",
    );
    assertStringIncludes(skeptic, "**Wording-as-compliance evidence**");
    assertStringIncludes(
      skeptic,
      "**Unsupported intermediate-failure-to-mistake claim**",
    );
    assertStringIncludes(
      skeptic,
      "validation, normalization, fallback, final result, or mistake/accounting",
    );

    const critic = section(
      prompt,
      "## Step 5.5: Completeness critic",
      "## Step 6: Output the consolidated report",
    );
    assertStringIncludes(critic, "**Prompt-change coverage**");
    assertStringIncludes(critic, "finding, covered, or GAP");
    assertStringIncludes(critic, "No blanket empirical gate applies");
    assertStringIncludes(
      critic,
      "Silent or incomplete reviewer outputs count as no disposition",
    );

    const report = section(
      prompt,
      "## Step 6: Output the consolidated report",
      "Omit empty severity sections",
    );
    for (
      const line of [
        "_Prompt-change classification:",
        "_Evidence level:",
        "_Gate outcome:",
        "_Cost: measured",
      ]
    ) {
      assertStringIncludes(report, line);
    }
    const audit = section(
      prompt,
      "## Audit trail",
      "Omit empty severity sections",
    );
    assertStringIncludes(audit, "**Prompt-change dispositions:**");
  });

  Deno.test(`${mode} prompt gates the skeptic skip narrowly and always runs the completeness critic`, () => {
    const skeptic = section(
      prompt,
      "## Step 4: Skeptic validation pass",
      "## Step 5: Collect, cross-reference, and deduplicate",
    );
    assertStringIncludes(skeptic, "**Skip condition (narrow):**");
    assertStringIncludes(skeptic, "ALL raw findings are empty");
    assertStringIncludes(skeptic, "explicit \`AUDITED CLEAN\` verdict");
    assertStringIncludes(
      skeptic,
      "Silent reviewer outputs, incomplete outputs, and open coverage findings never qualify",
    );
    assertStringIncludes(
      skeptic,
      "The Step 5.5 completeness critic always runs, including when this pass was skipped",
    );

    const dedup = section(
      prompt,
      "## Step 5: Collect, cross-reference, and deduplicate",
      "## Step 5.5: Completeness critic",
    );
    assertStringIncludes(
      dedup,
      "or the Step 4 skip condition qualified the run",
    );

    const guardrails = prompt.slice(prompt.indexOf("## Guardrails"));
    assertStringIncludes(
      guardrails,
      "The completeness critic remains a separate, always-run pass even when the skeptic is skipped",
    );
    const audit = section(
      prompt,
      "## Audit trail",
      "Omit empty severity sections",
    );
    assertStringIncludes(
      audit,
      "or \`skipped — all raw findings empty and every selected reviewer explicitly clean\`",
    );
  });

  Deno.test(`${mode} prompt carries no explanatory rationale sections`, () => {
    // Rationale moved to docs; the executable prompt ends with Guardrails.
    assertFalse(prompt.includes("## Best-practice rationale"));
    assertFalse(prompt.includes("## Token-minimization rationale"));
    assertStringIncludes(prompt, "## Guardrails");
    assertStringIncludes(
      prompt,
      "pass the smallest context that lets a reviewer do its job",
    );
  });
}
