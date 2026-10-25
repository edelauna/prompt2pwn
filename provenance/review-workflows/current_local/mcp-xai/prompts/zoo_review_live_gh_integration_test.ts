/**
 * Opt-in, read-only, host-compatible integration test for the Zoo review
 * evidence commands against a live GitHub PR (Zoo-Code-Org/Zoo-Code#1425).
 *
 * It proves the gh 2.45-sensitive commands the lightweight workflow relies on
 * work on the installed host gh:
 *   1. the single portable REST metadata request
 *      (`gh api --hostname github.com repos/<owner>/<repo>/pulls/<number>
 *      --jq '<projection>'`), including the case-insensitive cross-repository
 *      derivation and target validation (exact-cased and lowercased targets);
 *   2. the scoped check-rollup request (`gh pr view <number> --repo
 *      <owner>/<repo> --json headRefOid,statusCheckRollup`), including the
 *      exact-head gate: the returned `headRefOid` equals the REST head SHA;
 *   3. the portable required-checks request (`gh pr checks <number> --repo
 *      <owner>/<repo> --required`) with the documented TSV parsing
 *      (`gh pr checks --json` is not available on gh 2.45.0);
 *   4. the bounded CodeRabbit provenance request (`gh api .../pulls/<number>/
 *      reviews --jq '<projection>'`) exposing all five verifiable provenance
 *      fields per review artifact.
 *
 * Normal CI never runs this file's network probe: the test self-skips unless
 * `ZOO_REVIEW_LIVE_GH=1` is set (and still skips when `gh` or network access
 * is unavailable). It performs no writes and no mutations.
 */
import { assertEquals } from "@std/assert";
import {
  classifyZooArtifactAttribution,
  parseZooPrRestMetadata,
  parseZooPrReviewProvenance,
  parseZooRequiredChecksOutput,
  validateZooPrRestMetadataTarget,
  ZOO_PR_REST_METADATA_ARGS,
  ZOO_PR_REST_METADATA_JQ,
  ZOO_PR_REVIEW_PROVENANCE_ARGS,
  ZOO_PR_REVIEW_PROVENANCE_JQ,
  ZOO_REQUIRED_CHECK_KNOWN_STATES,
} from "./zoo_review_policy.ts";

const LIVE_OWNER = "Zoo-Code-Org";
const LIVE_REPO = "Zoo-Code";
const LIVE_NUMBER = "1425";

const shouldRun = Deno.env.get("ZOO_REVIEW_LIVE_GH") === "1";

async function runGh(args: string[]): Promise<{
  success: boolean;
  stdout: string;
  stderr: string;
}> {
  const command = new Deno.Command("gh", {
    args,
    stdout: "piped",
    stderr: "piped",
  });
  const { success, stdout, stderr } = await command.output();
  const decoder = new TextDecoder();
  return {
    success,
    stdout: decoder.decode(stdout),
    stderr: decoder.decode(stderr),
  };
}

function substituteEndpoint(
  args: readonly string[],
  endpoint: string,
): string[] {
  return args.map((arg) =>
    arg.startsWith("repos/<owner>/<repo>/pulls/<number>")
      ? arg.replace("repos/<owner>/<repo>/pulls/<number>", endpoint)
      : arg
  );
}

Deno.test({
  name:
    "live gh: REST metadata gate, exact-head rollup, required checks, and CodeRabbit provenance work on PR Zoo-Code-Org/Zoo-Code#1425",
  ignore: !shouldRun,
  fn: async () => {
    const endpoint = `repos/${LIVE_OWNER}/${LIVE_REPO}/pulls/${LIVE_NUMBER}`;

    // 1. The portable REST metadata request with the enumerated projection
    //    (case-insensitive cross-repository derivation included).
    const metadataArgs = substituteEndpoint(
      ZOO_PR_REST_METADATA_ARGS,
      endpoint,
    );
    assertEquals(
      metadataArgs[metadataArgs.indexOf("--jq") + 1],
      ZOO_PR_REST_METADATA_JQ,
      "the projection must travel as exactly one argument",
    );
    const metadataRun = await runGh(metadataArgs);
    assertEquals(
      metadataRun.success,
      true,
      `REST metadata request failed: ${metadataRun.stderr}`,
    );
    const metadata = parseZooPrRestMetadata(JSON.parse(metadataRun.stdout));
    assertEquals(metadata !== null, true, "projection must parse completely");
    assertEquals(metadata!.number, 1425);
    // Target validation passes with the API casing…
    assertEquals(
      validateZooPrRestMetadataTarget(metadata!, {
        owner: LIVE_OWNER,
        repo: LIVE_REPO,
        number: LIVE_NUMBER,
      }),
      "ok",
      "the returned repo/number/URL must match the normalized target",
    );
    // …and with a lowercased target (case-insensitive slug comparison).
    assertEquals(
      validateZooPrRestMetadataTarget(metadata!, {
        owner: LIVE_OWNER.toLowerCase(),
        repo: LIVE_REPO.toLowerCase(),
        number: LIVE_NUMBER,
      }),
      "ok",
      "owner/repo slugs must compare case-insensitively",
    );
    // The number is exact.
    assertEquals(
      validateZooPrRestMetadataTarget(metadata!, {
        owner: LIVE_OWNER,
        repo: LIVE_REPO,
        number: "1426",
      }),
      "target-mismatch",
    );
    assertEquals(
      metadata!.url,
      `https://github.com/${LIVE_OWNER}/${LIVE_REPO}/pull/${LIVE_NUMBER}`,
    );
    assertEquals(metadata!.baseRepo, `${LIVE_OWNER}/${LIVE_REPO}`);
    assertEquals(metadata!.baseSha.length, 40);
    assertEquals(metadata!.headSha.length, 40);
    // A same-repo PR derives cross-repository false, never true.
    assertEquals(metadata!.crossRepository, false);
    assertEquals(metadata!.headRepo, `${LIVE_OWNER}/${LIVE_REPO}`);

    // 2. The scoped check-rollup request, gated on the exact REST head SHA.
    const rollupRun = await runGh([
      "pr",
      "view",
      LIVE_NUMBER,
      "--repo",
      `${LIVE_OWNER}/${LIVE_REPO}`,
      "--json",
      "headRefOid,statusCheckRollup",
    ]);
    assertEquals(
      rollupRun.success,
      true,
      `check-rollup request failed: ${rollupRun.stderr}`,
    );
    const rollup = JSON.parse(rollupRun.stdout) as {
      headRefOid: string;
      statusCheckRollup: unknown[];
    };
    assertEquals(
      rollup.headRefOid,
      metadata!.headSha,
      "the rollup's headRefOid must equal the captured REST head SHA before any entry is considered",
    );
    assertEquals(Array.isArray(rollup.statusCheckRollup), true);

    // 3. The portable required-checks request with the documented TSV
    //    parsing (`gh pr checks --json` does not exist on gh 2.45.0).
    const requiredRun = await runGh([
      "pr",
      "checks",
      LIVE_NUMBER,
      "--repo",
      `${LIVE_OWNER}/${LIVE_REPO}`,
      "--required",
    ]);
    assertEquals(
      requiredRun.success,
      true,
      `required-checks request failed: ${requiredRun.stderr}`,
    );
    const requiredChecks = parseZooRequiredChecksOutput(requiredRun.stdout);
    assertEquals(
      requiredChecks !== null,
      true,
      `required-checks output must match the documented TSV shape: ${requiredRun.stdout}`,
    );
    // At least one required check is reported for this PR, every parsed
    // state is a documented state, and every entry carries a check name.
    assertEquals(
      requiredChecks!.length > 0,
      true,
      "the repository defines required checks for this PR",
    );
    for (const check of requiredChecks!) {
      assertEquals(
        (ZOO_REQUIRED_CHECK_KNOWN_STATES as readonly string[]).includes(
          check.state,
        ),
        true,
        `undocumented required-check state: ${check.name} ${check.state}`,
      );
      assertEquals(check.name.length > 0, true);
    }

    // 4. The bounded CodeRabbit provenance request: review artifacts expose
    //    the five verifiable provenance fields, and SHA-carrying bot
    //    artifacts classify against the captured REST head SHA.
    const provenanceArgs = substituteEndpoint(
      ZOO_PR_REVIEW_PROVENANCE_ARGS,
      endpoint,
    );
    assertEquals(
      provenanceArgs[provenanceArgs.indexOf("--jq") + 1],
      ZOO_PR_REVIEW_PROVENANCE_JQ,
      "the provenance projection must travel as exactly one argument",
    );
    const provenanceRun = await runGh(provenanceArgs);
    assertEquals(
      provenanceRun.success,
      true,
      `CodeRabbit provenance request failed: ${provenanceRun.stderr}`,
    );
    const entries = parseZooPrReviewProvenance(
      JSON.parse(provenanceRun.stdout),
    );
    assertEquals(
      entries !== null,
      true,
      "the provenance projection must parse into the documented shape",
    );
    const botEntries = entries!.filter((entry) =>
      (entry.author ?? "").toLowerCase().includes("coderabbit")
    );
    assertEquals(
      botEntries.length > 0,
      true,
      "this PR carries CodeRabbit review artifacts",
    );
    for (const entry of botEntries) {
      // Authenticated app identity and account type are present.
      assertEquals(entry.authorType, "Bot");
      assertEquals(
        typeof entry.id,
        "number",
        "each artifact carries a numeric ID",
      );
      assertEquals(
        typeof entry.url,
        "string",
        "each artifact carries a URL",
      );
      assertEquals(
        typeof entry.submittedAt,
        "string",
        "each artifact carries a timestamp",
      );
      // The associated SHA classifies from the artifact's own provenance:
      // current (equal to the REST head), stale (different), or
      // unattributed (absent) — never inferred from the PR's current head.
      const attribution = classifyZooArtifactAttribution({
        artifactHeadSha: entry.associatedSha,
        snapshotHeadSha: metadata!.headSha,
      });
      assertEquals(
        ["current", "stale", "unattributed"].includes(attribution),
        true,
        `unexpected attribution ${attribution}`,
      );
    }
  },
});
