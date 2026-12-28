# Zoo Code review REST metadata update

[workflow.patch](workflow.patch) records the deployed update to the lightweight Zoo Code review instructions and its corresponding test changes. The baseline is the four workflow files in the local `provenance/review-workflows/current_local` snapshot. Apply the patch from the root of a checkout containing that workflow baseline.

The review tool now reads PR metadata through GitHub REST, verifies repository identity and the exact head, and uses the returned base and head SHAs to resolve the merge base. The committed diff is pinned to the verified commits. Local-only changes are reported separately. Missing SHAs or an unverifiable merge base produce an inconclusive review.

The focused test run passed 83 tests. The live MCP tool returned the updated query and merge-base instructions after deployment. The deployed image overlays the two production workflow files on the previous server image.
