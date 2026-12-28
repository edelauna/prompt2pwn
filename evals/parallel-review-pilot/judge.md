# Pilot scoring rubric

Freeze the answer key before the first review. Give the judge the key, an opaque
trial ID, the case ID, and the final findings from that trial. Omit the workflow
text, prompt revision, reviewer names, routing details, model usage, verdict
prose, and intermediate tool results. Read results in a fresh judge session.
Keep the trial-to-variant mapping outside that session.

For each trial:

1. Match a finding to an expected issue only when it identifies the same
   underlying problem and an appropriate changed location or affected contract.
   Equivalent phrasing or severity does not affect a match.
2. Count each expected issue at most once. List repeated findings about that
   issue as duplicates and exclude them from recall and false positives.
3. Classify unmatched findings as either contradicted by the frozen evidence, or
   new matters for human adjudication. Do not treat every unfamiliar finding as
   a false positive. Record advisory findings separately from actionable ones.
4. Return the opaque trial ID, matched issue IDs, duplicates, contradicted
   findings with reasons, and new findings needing adjudication. Return no guess
   about the reviewed prompt version.

Resolve borderline matches and novel findings before unblinding. Then join to
the mapping and report matched expected issues, recall for cases with expected
issues, and false findings per review, including on the clean control. Report
advisory results separately when useful. Show token usage, routing tags, and
skip or launch decisions alongside the quality scores. The pilot has only three
PRs. Use it to examine harness behavior and cost.
