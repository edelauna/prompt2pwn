# Review-workflow safeguard matrix: 2026-09-06 image vs current local

Comparison basis: `image_da2878d7c830_2026-09-06/` (tag `rollback-20260922`,
image created 2026-09-06) and `image_ac800c5e893f_2026-09-22/` (running
server image) against `current_local/`, captured before reconciliation.
Attribution uses the Sep6-vs-Sep22 diffs: a drop already present in the Sep22
image happened in the approved Sep22 build; later drift is local-era.

Status values: PRESERVED, SUPERSEDED-PRESERVED (replaced design, protection
kept), RESTORED (missing safeguard restored by this reconciliation),
NOT-RESTORED-DESIGN-CHOICE (conflict resolved toward current rules),
RATIONALE-ONLY-REMOVAL, STRENGTHENED, CURRENT-ONLY.

## 1. Evidence budget

| Historical safeguard (Sep6 citation) | Status | Current counterpart |
|---|---|---|
| `MAX_ZOO_REVIEW_EVIDENCE_UNITS = 12`; "at least this many units stay reserved ... for exactly one selected optional action"; CI bundle (3 units) OR targeted validation, "never both" (`zooBudgetReservesOneOptionalAction`, `zooBudgetAdmitsOptionalAction`, `MIN_ZOO_REVIEW_RESERVED_EVIDENCE_UNITS`) | SUPERSEDED-PRESERVED | `ZOO_EVIDENCE_BUDGET_PARTITION` = 13 (snapshot 9, ciSynthesis 2, runtimeIntrospection 1, targetedValidation 1); "Reservations are per phase ... a phase that needs more than its reservation records a gap instead of borrowing." The 13-unit budget is current-approved and unchanged by this work. Same protections: CI cannot be starved, one validation maximum. |
| Budget accounting "per executed program/API request, never per shell wrapper"; compound-operator ban | PRESERVED | `FORBIDDEN_COMPOUND_OPERATORS`, `findForbiddenCompoundOperator`, budget rule 2/3, helper call now also counted. |

## 2. PR snapshot evidence

| Historical safeguard | Status | Current counterpart |
|---|---|---|
| Shared gate + two continuations: "Metadata is requested exactly once; no continuation repeats it" | SUPERSEDED-PRESERVED | Exact-match / remote-only plans; `pr-view` runs once per plan; identity + exact head SHA still gate local-file use. |
| "every PR gh call is explicitly scoped to the target repository" (`--repo <owner>/<repo>`, "never the ambient repository") | RESTORED | Dropped in the Sep22 build for all four PR read items; restored on `pr-view`, `pr-diff`, `pr-remote-view`, `pr-remote-diff` with regression test "every enumerated PR gh call is explicitly scoped to the target repository". Material because in remote-only mode the ambient repository is by definition not the PR repository; `gh pr diff <number>` without `--repo` would query the wrong repository. |
| `--color never` on `gh pr diff` (patch-byte determinism) | RESTORED | Restored on both diff items with the same test. |
| Portable REST metadata path (`ZOO_PR_REST_METADATA_JQ/ARGS`), "no plan ever requests [baseRefOid]" because host gh 2.45.0 lacks it | NOT-RESTORED-DESIGN-CHOICE | Sep22 moved to `gh pr view --json baseRefOid,...`; local re-added the REST args/parsers as data + tests. Portability failure now lands in "unavailable API → remote-only plan" (fail-closed: local files stay unusable, patch substitutes). Tradeoff documented; budget untouched. |
| Metadata validation "before trusting" (case-insensitive slug + exact number + canonical URL) and `classifyZooPrMetadataEvidence` (unavailable/incompatible → INCONCLUSIVE) | NOT-RESTORED-DESIGN-CHOICE | `validateZooPrRestMetadataTarget` (slug or canonical URL, case-insensitive) and parsers kept as policy data + tests; the workflow routes unavailable API to remote-only and INCONCLUSIVE only when the patch cannot support review. Current remote-only substitution design preferred. |
| Fork metadata coherence (`zooForkMetadataIsCoherent`, deleted fork → remote-only) | SUPERSEDED-PRESERVED | `headRepo` non-null in the local projection: a deleted fork fails parsing (fail closed); mismatch/foreign/deleted all select remote-only. |
| Identity helpers `zooSlugEquals`, `zooCanonicalPrUrlMatches` | SUPERSEDED-PRESERVED | Folded into `validateZooPrRestMetadataTarget` (lowercased slug or canonical-URL comparison) and `parseZooPrUrl` canonicalization. |

## 3. CI evidence and verdict

| Historical safeguard | Status | Current counterpart |
|---|---|---|
| Optional CI bundle: rollup gated on "returned headRefOid must equal the captured REST head SHA"; "a different headRefOid makes every rollup entry stale evidence, never a CI failure" | SUPERSEDED-STRENGTHENED | Exact-SHA gate in `prSnapshotSection` + `ci-checks-pr` condition "a failed gate makes this stale evidence, never a pass"; plus mutation/lifecycle synthesis (`greenCannotErase`). |
| Required checks: `gh pr checks --required` TSV; "only the literal fail state ... is a failure; pass, skipping, and pending never fail"; `requiredCheckFailedAtSnapshotSha → FAIL` verdict input | RESTORED (minimal) | Parser data + `ZOO_REQUIRED_CHECK_KNOWN_STATES` already re-added locally (tests only). Restored the verdict input `requiredCheckFailedAtSnapshotSha` with the FAIL branch, the Phase 4 requiredness rule (requiredness from the repository's own discovered CI configuration or check evidence; literal FAIL at the exact snapshot SHA is an actionable finding), and the Phase 7 rule "Cancelled, skipped, neutral, superseded, and non-required checks never fail the review by themselves." No budget increase: uses existing CI-synthesis evidence. Tests: "an explicit current required-check failure at the captured exact SHA fails, and only that". |
| "a deterministic targeted-validation failure is FAIL, not a pass" (verdict precedence before escalation) | RESTORED | The Sep22 build removed the branch while the Phase 6/7 text kept the rule (text/helper drift the policy exists to prevent). Restored `if (input.validationRan && !input.validationPassed) return "FAIL";` ahead of escalation, with tests. |
| Metadata unavailability → INCONCLUSIVE; "two needed optional actions" → INCONCLUSIVE | NOT-RESTORED-DESIGN-CHOICE | First superseded by remote-only substitution (Section 2). Second made unreachable by the partition (both reservations always exist). Phase 7 keeps INCONCLUSIVE for unsupported decisions. |
| CodeRabbit provenance: bounded first-page request, five verifiable fields, SHA-based attribution, no-SHA = unattributed | SUPERSEDED-STRENGTHENED | `CODE_RABBIT_PROVENANCE_FIELDS`, `classifyZooArtifactAttribution`, provenance fetchable via the bounded `ci-artifact-detail` item, stale/unattributed "hints, never pass evidence". |

## 4. Snapshot integrity and delegation

| Historical safeguard | Status | Current counterpart |
|---|---|---|
| Dirty fingerprint: never `git diff HEAD` alone; untracked hash coverage; fail-closed | PRESERVED | `ZOO_DIRTY_FINGERPRINT_SPEC` verbatim; branch hash items consolidated 3→1 with a fixed-order marker digest (same coverage, fewer units). |
| Zero delegation, read-only adapter, approval boundaries, escalation criteria | PRESERVED | Rules 1/5/6, escalation list (now also mentions protective-history escalations). |
| Deep workflow (parallel) routing, skeptic validator, completeness critic, completion contract | STRENGTHENED | Local era added: changed-data contract brief (1.5i), triggered prompt-change checklist (1.5j), mutation patterns 14–15, new skeptic rejection classes, changed-data/prompt-change coverage gates, completion contract passed verbatim, "navigation, not proof" grounding rule. Removals are rationale-only (Section 6). |
| post-review-comments: direct `gh api ... --method POST --argjson` | STRENGTHENED (Sep22 build) | PENDING-only contract, forbidden-operations list, target validation, head reconfirmation, zero-comment rule, bounded duplicate lookup, approval gate, single-use-token staging, helper-mediated no-shell mutation, exit-6 reconciliation. |

## 5. Current-only additions (no Sep6 counterpart)

`zoo_runtime_inspection*.ts` (closed-world, metadata-only, read-only helper
policy `ZOO_RUNTIME_INSPECTION_POLICY`), `modes/review.yaml`,
`commands/*.md`, `install_review_mode.ts`, `post_review_comments_payload_store.ts`,
`post_review_comments_prepare_tool.ts`, `command_args.ts`, payload endpoint in
`server.ts` (size caps, token pattern, generic errors), prompt-change policy
data, CI-synthesis policy, protective-history plan.

## 6. Rationale-only removals (documented, not restored)

1. `shellQuoteZooArgument` and the quoting of rendered plan arguments (Sep6:
   "so every argument ... always arrives as exactly one shell word"). Current
   plan items contain no multi-word argument; the REST jq projections are no
   longer plan items, so the helper changes no rendered output today.
   Revisit if a plan item ever carries a multi-word argument.
2. GH 2.45.0 host capability fixtures (`GH_2_45_PR_VIEW_JSON_FIELDS`,
   `GH_2_45_PR_CHECKS_FLAGS`, `ZOO_CHECK_ROLLUP_JSON_FIELDS`). Host-pinned
   fixture data; superseded by discovered-configuration rules and
   documented-shape parsing.
3. Parallel workflow "Best-practice rationale" and "Token-minimization
   rationale" prose sections. Pure rationale; the slicing/digest/Read
   mechanics and the token-discipline instruction remain.
4. Sep6-only test names that assert superseded designs (gate/continuation,
   fork matrix, quoting, host fixtures, one-optional-action reservation) were
   not resurrected; the four safeguard-relevant dropped assertions are
   re-covered by the restored-safeguard tests.

## 7. Test coverage delta

Policy tests: Sep6 44 → Sep22 17 → local 42, +3 restored-safeguard tests in
this work = 45. Sep6-only names are listed in the capture
`MANIFEST.json`-preserved Sep6 sources; the material ones map to Sections
2–3. Canonical suite (`deno task test:review-workflows`): 274 passed; the one
failure (`mcp_project_config_test.ts`, untracked `.mcp.json` uses the
Docker-internal hostname `mcp-xai:1337` instead of loopback) is pre-existing,
unrelated, and intentionally not modified.
