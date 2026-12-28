/**
 * Focused tests for the canonical `review` custom mode
 * ([`modes/review.yaml`](modes/review.yaml)) and its wiring into the
 * `/zoo-code-review` command. Schema expectations mirror the Zoo Code 3.80.1
 * extension bundle (see [`review_mode_schema.ts`](review_mode_schema.ts)).
 *
 * The final test is an opt-in host integration check (set
 * `ZOO_HOST_INTEGRATION=1`) comparing the mutable user-global files with the
 * canonical sources; it never runs in the normal suite.
 */

import { assertEquals, assertFalse, assertStringIncludes } from "@std/assert";
import { parse as parseYaml } from "yaml";
import {
  findModeBySlug,
  REVIEW_MODE_GROUPS,
  REVIEW_MODE_MCP_SERVER,
  REVIEW_MODE_SLUG,
  validateZooCustomModesDoc,
  ZOO_MODE_GROUPS,
  ZooCustomModesDoc,
} from "./review_mode_schema.ts";

const canonicalModeUrl = new URL("./modes/review.yaml", import.meta.url);
const lightCommandUrl = new URL(
  "./commands/zoo-code-review.md",
  import.meta.url,
);
const deepCommandUrl = new URL(
  "./commands/parallel-code-review.md",
  import.meta.url,
);
const pendingCommandUrl = new URL(
  "./commands/post-review-comments.md",
  import.meta.url,
);

function parseCommandFrontmatter(markdown: string): Record<string, string> {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) throw new Error("Command has no valid frontmatter block");
  const metadata: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const separator = line.indexOf(":");
    if (separator < 1) throw new Error(`Malformed frontmatter line: ${line}`);
    const key = line.slice(0, separator);
    if (key in metadata) throw new Error(`Duplicate frontmatter key: ${key}`);
    metadata[key] = line.slice(separator + 1).trim();
  }
  return metadata;
}

async function loadCanonicalDoc(): Promise<ZooCustomModesDoc> {
  const text = await Deno.readTextFile(canonicalModeUrl);
  const doc = parseYaml(text) as ZooCustomModesDoc;
  return doc;
}

Deno.test("canonical review mode parses and validates against the 3.80.1 schema", async () => {
  const doc = await loadCanonicalDoc();
  const result = validateZooCustomModesDoc(doc);
  assertEquals(result.errors, []);
  assertEquals(result.valid, true);
  // Root key and exactly one mode entry, per the installed schema.
  assertEquals(Object.keys(doc), ["customModes"]);
  assertEquals(doc.customModes.length, 1);
  // Every group identifier must be one verified to exist in 3.80.1.
  for (const entry of doc.customModes[0].groups) {
    const name = typeof entry === "string" ? entry : entry[0];
    assertEquals(
      (ZOO_MODE_GROUPS as readonly string[]).includes(name),
      true,
      `group ${name} is not a verified 3.80.1 mode group`,
    );
  }
});

Deno.test("canonical review mode is least privilege", async () => {
  const mode = findModeBySlug(await loadCanonicalDoc(), REVIEW_MODE_SLUG);
  assertFalse(mode === undefined, "canonical review mode missing");
  const reviewMode = mode!;
  assertEquals(reviewMode.slug, "review");
  assertEquals(reviewMode.name, "🔎 Review");
  // Exactly the read/search, command, and MCP capabilities the lightweight
  // workflow needs — and nothing else.
  assertEquals([...reviewMode.groups], [...REVIEW_MODE_GROUPS]);
  assertEquals([...reviewMode.groups], ["read", "command", "mcp"]);
  // No edit group: the reviewer must not carry file-modification tools.
  assertFalse(
    reviewMode.groups.some((entry) =>
      (typeof entry === "string" ? entry : entry[0]) === "edit"
    ),
    "review mode must not include the edit group",
  );
  // No delegation group (modes grants switch_mode/new_task; it is
  // always-available at platform level, so instructions must prohibit it).
  assertFalse(
    reviewMode.groups.some((entry) =>
      (typeof entry === "string" ? entry : entry[0]) === "modes"
    ),
    "review mode must not include the modes group",
  );
  assertFalse(
    reviewMode.groups.some((entry) =>
      ((typeof entry === "string" ? entry : entry[0]) as string) === "browser"
    ),
    "review mode must not include browser",
  );
  // MCP is narrowed to exactly the read-only search server.
  assertEquals(reviewMode.allowedMcpServers, [REVIEW_MODE_MCP_SERVER]);
  assertEquals(reviewMode.source, "global");
});

Deno.test("zoo-code-review command targets the canonical review mode slug; deep command is unchanged", async () => {
  const lightMetadata = parseCommandFrontmatter(
    await Deno.readTextFile(lightCommandUrl),
  );
  assertEquals(lightMetadata.mode, REVIEW_MODE_SLUG);
  const doc = await loadCanonicalDoc();
  assertFalse(
    findModeBySlug(doc, lightMetadata.mode) === undefined,
    "command references a mode slug missing from the canonical modes document",
  );
  const deepMetadata = parseCommandFrontmatter(
    await Deno.readTextFile(deepCommandUrl),
  );
  assertEquals(deepMetadata.mode, "code");
  // The pending-comments command runs in the same review mode; the mode
  // authorizes both workflows explicitly (asserted below).
  const pendingMetadata = parseCommandFrontmatter(
    await Deno.readTextFile(pendingCommandUrl),
  );
  assertEquals(pendingMetadata.mode, REVIEW_MODE_SLUG);
});

Deno.test("review mode explicitly authorizes both review workflows without broadening capability", async () => {
  const mode = findModeBySlug(await loadCanonicalDoc(), REVIEW_MODE_SLUG)!;
  const combined = `${mode.roleDefinition}\n${mode.customInstructions ?? ""}`;
  for (
    const marker of [
      "/zoo-code-review",
      "/post-review-comments",
      "get_zoo_code_review_workflow",
      "get_post_review_comments_workflow",
      "explicit user approval",
      "PENDING",
      "prepare_post_review_comments_payload",
      "single-use token",
    ]
  ) {
    assertStringIncludes(combined, marker);
  }
  // The token flow replaced the scratch-file flow: no scratch exception may
  // remain anywhere in the mode, which has no write capability at all.
  assertFalse(combined.includes("scratch input file"));
  assertFalse(combined.includes("system temporary directory"));
  assertStringIncludes(combined, "never write scratch files");
  // The authorization covers exactly the two review workflows; the deep
  // multi-persona workflow stays out of scope, and the role stays concise.
  assertFalse(/get_parallel_code_review_workflow/.test(combined));
  assertFalse(/REVIEW-ONLY PASS|VALIDATED PASS|ESCALATE/.test(combined));
});

Deno.test("review mode enforces one-parent, no edits, no delegation, and bounded validation without duplicating the workflow", async () => {
  const mode = findModeBySlug(await loadCanonicalDoc(), REVIEW_MODE_SLUG)!;
  const combined = `${mode.roleDefinition}\n${mode.customInstructions ?? ""}`;
  // One-parent, no delegation.
  assertStringIncludes(combined, "one-parent");
  assertStringIncludes(combined, "never delegate");
  assertStringIncludes(combined, "new_task");
  assertStringIncludes(combined, "switch_mode");
  // No source or configuration edits, no repo-state churn.
  assertStringIncludes(combined, "never edit");
  assertStringIncludes(combined, "checkout");
  assertStringIncludes(combined, "stash");
  assertStringIncludes(combined, "clone");
  assertStringIncludes(combined, "install dependencies");
  assertStringIncludes(combined, "snapshot");
  assertStringIncludes(combined, "caches");
  // Bounded validation and approvals.
  assertStringIncludes(combined, "at most one targeted validation");
  assertStringIncludes(combined, "never auto-approve");
  // Evidence-first role and authoritative workflow.
  assertStringIncludes(combined, "evidence-first");
  assertStringIncludes(combined, "synthesize exact-SHA CI evidence");
  assertStringIncludes(combined, "inspect_zoo_runtime_state");
  assertStringIncludes(combined, "authoritative");
  assertStringIncludes(combined, "evidence-scoped verdict");
  // The mode stays a role/boundary definition: it must not duplicate the
  // authoritative MCP workflow (grammar, verdict catalog, budget tables).
  const combinedLength = combined.length;
  assertEquals(
    combinedLength < 3_000,
    true,
    `role+instructions must stay concise (got ${combinedLength} chars)`,
  );
  assertFalse(/REVIEW-ONLY PASS/.test(combined));
  assertFalse(/VALIDATED PASS/.test(combined));
  assertFalse(/ESCALATE/.test(combined));
  assertFalse(/origin\/main/.test(combined));
  assertFalse(/get_parallel_code_review_workflow/.test(combined));
});

Deno.test("opt-in host integration: global mode and command match canonical (ZOO_HOST_INTEGRATION=1)", async () => {
  if (Deno.env.get("ZOO_HOST_INTEGRATION") !== "1") {
    console.log(
      "skipping host integration assertions (set ZOO_HOST_INTEGRATION=1)",
    );
    return;
  }
  const home = Deno.env.get("HOME")!;
  const globalModeText = await Deno.readTextFile(
    `${home}/.vscode-server/data/User/globalStorage/zoocodeorganization.zoo-code/settings/custom_modes.yaml`,
  );
  const globalDoc = parseYaml(globalModeText) as ZooCustomModesDoc;
  assertEquals(validateZooCustomModesDoc(globalDoc).errors, []);
  const canonicalMode = findModeBySlug(
    await loadCanonicalDoc(),
    REVIEW_MODE_SLUG,
  )!;
  const globalMode = findModeBySlug(globalDoc, REVIEW_MODE_SLUG);
  assertFalse(
    globalMode === undefined,
    "global custom_modes.yaml lacks the review mode",
  );
  assertEquals(globalMode, canonicalMode);
  const globalCommandText = await Deno.readTextFile(
    `${home}/.roo/commands/zoo-code-review.md`,
  );
  assertEquals(
    globalCommandText,
    await Deno.readTextFile(lightCommandUrl),
  );
  assertEquals(
    parseCommandFrontmatter(globalCommandText).mode,
    REVIEW_MODE_SLUG,
  );
});
