# Parallel review pilot results

The pilot completed its 12 scheduled attempts. Eight produced a final review and
four hit the nine-minute limit. All eight completed reviews passed the model,
tool, and file-access audit. The pilot gives no basis for preferring either
prompt or starting the full 60-review run.

## Setup

The [case manifest](cases.json) pins the deployed baseline, the recovered
candidate, and the exact base and head commits for the three PR snapshots. Each
prompt ran twice on each snapshot with Claude Sonnet 5.6, the same read-only
evidence, and a fresh container. The isolated runner supplied an exported head
tree and pinned diff. Live GitHub, CI, review-cache, and memory reads were
outside the pilot. Parent and delegated access probes passed before the trials.
A tool-free judge then received final findings and the frozen answer key. Trial
assignments were joined after scoring.

## Results

| Measure                                               |  Baseline | Candidate |
| ----------------------------------------------------- | --------: | --------: |
| Completed attempts                                    |     4 / 6 |     4 / 6 |
| Timeouts                                              |     2 / 6 |     2 / 6 |
| Known actionable finding, among completed runs        |     0 / 1 |     0 / 1 |
| Known advisory finding, among completed runs          |     1 / 1 |     1 / 1 |
| Findings contradicted by the frozen key               |         0 |         0 |
| Novel findings requiring adjudication                 |         7 |         6 |
| Clean-control reviews with a novel finding            |     1 / 2 |     1 / 2 |
| Reviewer calls in completed runs                      |        25 |        25 |
| Skeptic calls in completed runs                       |         4 |         4 |
| Model tokens in completed runs, including cache reads | 7,627,040 | 7,874,895 |
| Output tokens in completed runs                       |   185,437 |   213,599 |
| Combined elapsed time for completed runs              |  20.1 min |  21.0 min |
| Reported list-price cost for completed runs           |     $6.10 |     $6.63 |

Both variants completed both release controls and timed out once each on the
run-state and terminal-prompt cases. Their remaining run-state reviews missed
the pinned phase-derivation test gap. Both completed terminal-prompt reviews
matched the expected shell-contract documentation advisory. This gives each
variant 1/2 recall over the known issues with a completed review, or 1/4
findings delivered over the scheduled issue-bearing attempts when timeouts are
counted as producing no findings.

The judge found zero contradictions against the frozen key. The 13 novel claims
are unadjudicated, so this does not establish a zero false-positive rate. The
cost totals exclude timeouts because they produced no final usage record.
Claude's $0.09 list-price estimate for the final judge is separate from the
review costs. List-price estimates are not subscription charges.

## Routing

The candidate tagged `changed-data-contract` on both completed production cases
and used `docs-config-only` on both release controls. The completed candidate
reviews did not report firing `prompt-behavior`. The terminal case changed what
the prompt reports through a source helper. It did not directly edit a prompt
template. The skeptic ran in every completed review, so the pilot did not
exercise a confirmed skeptic skip.

Before a larger comparison, include a direct prompt-template case and choose a
time budget that reflects the pilot's observed runtime. Report timeouts
alongside quality and estimate uncertainty across PRs when the sample is large
enough.
[Agent evaluation design guidance](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)
