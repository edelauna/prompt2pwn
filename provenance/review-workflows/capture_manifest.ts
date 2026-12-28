// Reproducible provenance capture for the review-workflow sources and
// renders. Writes only inside this snapshot directory.
//
//   deno run --allow-read --allow-write --allow-run \
//     provenance/review-workflows/capture_manifest.ts [--label local_before]
//
// What it does:
// 1. Copies the allowlisted review sources from the live workspace and from
//    the verified forensic image extractions into this directory.
// 2. Renders the current local prompt families with fixed builder arguments
//    into renders/<label>/ and hashes each render.
// 3. Records observed image metadata (IDs, created dates, tags, COPY layers)
//    via read-only docker inspect/history.
// 4. Writes MANIFEST.json (SHA-256 per file, origins, git state) and
//    MANIFEST.sha256.
//
// Origin copies come from /tmp/prompt2pwn-forensics, which was verified
// byte-identical to the pinned images via docker save + layer walk. When an
// origin is gone, existing snapshot copies are kept and the entry is labeled
// "origin-missing".

const SNAPSHOT_DIR = new URL(".", import.meta.url).pathname.replace(/\/$/, "");
const REPO_ROOT = new URL("../../", import.meta.url).pathname.replace(
  /\/$/,
  "",
);
const FORENSICS = "/tmp/prompt2pwn-forensics";

const LOCAL_ALLOW = [
  "mcp-xai/README.md",
  "mcp-xai/Dockerfile",
  "mcp-xai/command_args.ts",
  "mcp-xai/commands/parallel-code-review.md",
  "mcp-xai/commands/post-review-comments.md",
  "mcp-xai/commands/zoo-code-review.md",
  "mcp-xai/deno.json",
  "mcp-xai/deno.lock",
  "mcp-xai/docker_image_smoke_test.ts",
  "mcp-xai/dockerfile_packaging_test.ts",
  "mcp-xai/install_review_mode.ts",
  "mcp-xai/install_review_mode_test.ts",
  "mcp-xai/mcp_project_config_test.ts",
  "mcp-xai/modes/review.yaml",
  "mcp-xai/parallel_code_review_command_test.ts",
  "mcp-xai/parallel_code_review_tool.ts",
  "mcp-xai/parallel_code_review_tool_test.ts",
  "mcp-xai/post_pending_review_mutation.ts",
  "mcp-xai/post_pending_review_mutation_test.ts",
  "mcp-xai/post_review_comments_command_test.ts",
  "mcp-xai/post_review_comments_payload_store.ts",
  "mcp-xai/post_review_comments_prepare_tool.ts",
  "mcp-xai/post_review_comments_prepare_tool_test.ts",
  "mcp-xai/post_review_comments_tool.ts",
  "mcp-xai/post_review_comments_tool_test.ts",
  "mcp-xai/prompts/parallel_code_review.ts",
  "mcp-xai/prompts/parallel_code_review_test.ts",
  "mcp-xai/prompts/parallel_code_review_zoo_test.ts",
  "mcp-xai/prompts/post_review_comments.ts",
  "mcp-xai/prompts/post_review_comments_test.ts",
  "mcp-xai/prompts/zoo_code_review.ts",
  "mcp-xai/prompts/zoo_code_review_test.ts",
  "mcp-xai/prompts/zoo_review_live_gh_integration_test.ts",
  "mcp-xai/prompts/zoo_review_policy.ts",
  "mcp-xai/prompts/zoo_review_policy_test.ts",
  "mcp-xai/review_mode_schema.ts",
  "mcp-xai/review_mode_test.ts",
  "mcp-xai/server.ts",
  "mcp-xai/server_integration_test.ts",
  "mcp-xai/test.ts",
  "mcp-xai/zoo_code_review_command_test.ts",
  "mcp-xai/zoo_code_review_tool.ts",
  "mcp-xai/zoo_code_review_tool_test.ts",
  "mcp-xai/zoo_runtime_inspection.ts",
  "mcp-xai/zoo_runtime_inspection_test.ts",
  "mcp-xai/zoo_runtime_inspection_tool.ts",
  "mcp-xai/zoo_runtime_inspection_tool_test.ts",
  "evals/review-workflow-eval/README.md",
  "evals/review-workflow-eval/capture_variants.ts",
  "evals/review-workflow-eval/fixtures.ts",
  "evals/review-workflow-eval/harness.ts",
  "evals/review-workflow-eval/references.json",
] as const;

const IMAGE_SETS = [
  {
    dir: "image_ac800c5e893f_2026-09-22",
    origin: `${FORENSICS}/app`,
    imageId:
      "sha256:ac800c5e893fbd8f45eb443f38706353f9188a15b43b03729f6bc5c6362d56f8",
    tag: "edelauna/mcp-xai:latest",
    note: "Running server image mcp-xai-global; container created 2026-09-23.",
  },
  {
    dir: "image_da2878d7c830_2026-09-06",
    origin: `${FORENSICS}/rollback-20260922.d/app`,
    imageId:
      "sha256:da2878d7c83099a199f58366dedbc9dea3420f00b825fee6ac5f7bfed7667319",
    tag: "edelauna/mcp-xai:rollback-20260922",
    note:
      "Tag name is misleading: image was created 2026-09-06. Intermediate rollback source.",
  },
] as const;

const IMAGES_TO_OBSERVE = [
  "sha256:ac800c5e893fbd8f45eb443f38706353f9188a15b43b03729f6bc5c6362d56f8",
  "sha256:da2878d7c83099a199f58366dedbc9dea3420f00b825fee6ac5f7bfed7667319",
  "sha256:698e7166e7353b5de148bb6d2843b5d5c06d14a5e46d46bb9048d9fac0bd36b2",
  "sha256:9a06b953f0d98b0aab500c4876e6eb7b9acc66dd88a2d6f2b754e12b7013c12e",
] as const;

const PRIOR_RENDER_FILES = [
  "render_image.ts",
  "render_local_now.ts",
  "live_recheck.ts",
  "rendered_image_workflow.md",
  "rendered_local_now.md",
  "live_recheck_workflow.md",
] as const;

const EVAL_CAPTURES_REFERENCED = [
  "evals/review-workflow-eval/captures/served_workflow.md",
  "evals/review-workflow-eval/captures/current_local_workflow.md",
  "evals/review-workflow-eval/served_raw.txt",
  "evals/review-workflow-eval/served_recheck.txt",
] as const;

type FileEntry = {
  path: string;
  origin: string;
  originStatus: "captured" | "origin-missing";
  bytes: number;
  sha256: string;
};

async function sha256File(path: string): Promise<string> {
  const data = await Deno.readFile(path);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function copyInto(
  originPath: string,
  snapshotPath: string,
  origin: string,
  entries: FileEntry[],
) {
  try {
    await Deno.stat(originPath);
  } catch {
    try {
      await Deno.stat(snapshotPath);
      entries.push(await entryFor(snapshotPath, origin, "origin-missing"));
      return;
    } catch {
      return;
    }
  }
  await Deno.mkdir(snapshotPath.slice(0, snapshotPath.lastIndexOf("/")), {
    recursive: true,
  });
  await Deno.copyFile(originPath, snapshotPath);
  entries.push(await entryFor(snapshotPath, origin, "captured"));
}

async function entryFor(
  snapshotPath: string,
  origin: string,
  originStatus: FileEntry["originStatus"],
): Promise<FileEntry> {
  const data = await Deno.readFile(snapshotPath);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return {
    path: snapshotPath.slice(SNAPSHOT_DIR.length + 1),
    origin,
    originStatus,
    bytes: data.byteLength,
    sha256: [...new Uint8Array(digest)].map((b) =>
      b.toString(16).padStart(2, "0")
    ).join(""),
  };
}

async function runCommand(cmd: string[], cwd?: string): Promise<string | null> {
  try {
    const proc = new Deno.Command(cmd[0], {
      args: cmd.slice(1),
      cwd: cwd ?? REPO_ROOT,
      stdout: "piped",
      stderr: "null",
    });
    const { code, stdout } = await proc.output();
    if (code !== 0) return null;
    return new TextDecoder().decode(stdout).trim();
  } catch {
    return null;
  }
}

async function gitState() {
  const branch = await runCommand(["git", "rev-parse", "--abbrev-ref", "HEAD"]);
  const head = await runCommand(["git", "rev-parse", "HEAD"]);
  const status = await runCommand([
    "git",
    "status",
    "--porcelain",
    "--",
    "mcp-xai/prompts",
    "provenance",
  ]);
  const untracked = status === null
    ? null
    : status.split("\n").filter((l) => l.startsWith("??")).map((l) =>
      l.slice(3)
    );
  return { branch, head, untrackedPaths: untracked };
}

async function imageMetadata() {
  const images = [];
  for (const id of IMAGES_TO_OBSERVE) {
    const inspect = await runCommand([
      "docker",
      "image",
      "inspect",
      id,
      "--format",
      "{{.Id}}\t{{.Created}}\t{{json .RepoTags}}",
    ]);
    if (inspect === null) {
      images.push({
        requestedId: id,
        observed: null,
        note: "docker unavailable or image gone",
      });
      continue;
    }
    const [observedId, created, tagsJson] = inspect.split("\t");
    const history = await runCommand([
      "docker",
      "history",
      "--no-trunc",
      "--format",
      "{{.CreatedBy}}\t{{.CreatedAt}}",
      id,
    ]);
    const appLayers = history === null
      ? null
      : history.split("\n").filter((l) =>
        /COPY .*(server\.ts|prompts|deno\.json)|deno cache server\.ts|CMD \["deno" "run"/
          .test(l)
      );
    let tags: unknown = tagsJson;
    try {
      tags = JSON.parse(tagsJson);
    } catch {
      // keep raw string
    }
    images.push({
      requestedId: id,
      observed: { id: observedId, created, tags },
      observedAppBuildLayers: appLayers,
    });
  }
  return images;
}

type RenderResult = {
  variant: string;
  file: string;
  sha256: string | null;
  bytes: number | null;
  error: string | null;
};

async function renderLocalWorkflows(label: string): Promise<RenderResult[]> {
  const renderDir = `${SNAPSHOT_DIR}/renders/${label}`;
  await Deno.mkdir(renderDir, { recursive: true });
  const { buildZooCodeReviewWorkflow } = await import(
    `${REPO_ROOT}/mcp-xai/prompts/zoo_code_review.ts`
  );
  const { buildZooParallelCodeReviewWorkflow, buildParallelCodeReviewPrompt } =
    await import(
      `${REPO_ROOT}/mcp-xai/prompts/parallel_code_review.ts`
    );
  const { buildPostReviewCommentsWorkflow } = await import(
    `${REPO_ROOT}/mcp-xai/prompts/post_review_comments.ts`
  );
  const PR = "https://github.com/edelauna/prompt2pwn/pull/6";
  const variants: Array<{ name: string; build: () => string }> = [
    {
      name: "zoo-light-branch-origin-main",
      build: () => buildZooCodeReviewWorkflow({ target: "origin/main" }),
    },
    {
      name: "zoo-light-pr-6",
      build: () => buildZooCodeReviewWorkflow({ target: PR }),
    },
    {
      name: "parallel-deep-branch-origin-main",
      build: () =>
        buildZooParallelCodeReviewWorkflow({ target: "origin/main" }),
    },
    {
      name: "parallel-deep-pr-6",
      build: () => buildZooParallelCodeReviewWorkflow({ target: PR }),
    },
    {
      name: "parallel-legacy-prompt-origin-main",
      build: () => buildParallelCodeReviewPrompt({ target: "origin/main" }),
    },
    {
      name: "post-review-comments-default",
      build: () => buildPostReviewCommentsWorkflow(),
    },
    {
      name: "post-review-comments-pr-6",
      build: () => buildPostReviewCommentsWorkflow({ target: PR }),
    },
  ];
  const results: RenderResult[] = [];
  for (const variant of variants) {
    const file = `renders/${label}/${variant.name}.md`;
    try {
      const rendered = variant.build();
      await Deno.writeTextFile(`${SNAPSHOT_DIR}/${file}`, rendered);
      const data = new TextEncoder().encode(rendered);
      const digest = await crypto.subtle.digest("SHA-256", data);
      results.push({
        variant: variant.name,
        file,
        sha256: [...new Uint8Array(digest)].map((b) =>
          b.toString(16).padStart(2, "0")
        ).join(""),
        bytes: data.byteLength,
        error: null,
      });
    } catch (error) {
      results.push({
        variant: variant.name,
        file,
        sha256: null,
        bytes: null,
        error: String(error),
      });
    }
  }
  return results;
}

async function listFilesRecursive(dir: string): Promise<string[]> {
  const out: string[] = [];
  try {
    for await (const item of Deno.readDir(dir)) {
      const full = `${dir}/${item.name}`;
      if (item.isDirectory) out.push(...await listFilesRecursive(full));
      else if (item.isFile) out.push(full);
    }
  } catch {
    return out;
  }
  return out;
}

const args = Deno.args;
const labelIndex = args.indexOf("--label");
const label = labelIndex >= 0 ? args[labelIndex + 1] : "local_current";
const manifestBaseIndex = args.indexOf("--manifest-base");
const manifestBase = manifestBaseIndex >= 0
  ? args[manifestBaseIndex + 1]
  : "MANIFEST";
const noSync = args.includes("--no-sync");
const captureTime = new Date().toISOString();

const entries: FileEntry[] = [];

if (noSync) {
  // Re-render/hash mode: hash the preserved snapshot files in place. Origins
  // are recorded in the earlier MANIFEST.json; this manifest must not
  // overwrite it.
  const EXCLUDED = new Set([
    "capture_manifest.ts",
    "MANIFEST.json",
    "MANIFEST.sha256",
    `${manifestBase}.json`,
    `${manifestBase}.sha256`,
  ]);
  const preserved = (await listFilesRecursive(SNAPSHOT_DIR)).filter((f) => {
    const rel = f.slice(SNAPSHOT_DIR.length + 1);
    return !EXCLUDED.has(rel) && !rel.startsWith("renders/");
  });
  for (const f of preserved.sort()) {
    entries.push(
      await entryFor(f, "preserved-from-earlier-capture", "captured"),
    );
  }
} else {
  for (const rel of LOCAL_ALLOW) {
    await copyInto(
      `${REPO_ROOT}/${rel}`,
      `${SNAPSHOT_DIR}/current_local/${rel}`,
      `workspace:${rel}`,
      entries,
    );
  }

  for (const set of IMAGE_SETS) {
    const files = await listFilesRecursive(set.origin);
    for (const f of files.sort()) {
      if (f.endsWith("/ctf.ts") || f.endsWith("/ctf_old.ts")) continue;
      const rel = f.slice(set.origin.length + 1);
      await copyInto(
        f,
        `${SNAPSHOT_DIR}/${set.dir}/${rel}`,
        `image-extraction:${set.tag}:${rel}`,
        entries,
      );
    }
  }

  for (const f of PRIOR_RENDER_FILES) {
    await copyInto(
      `${FORENSICS}/${f}`,
      `${SNAPSHOT_DIR}/renders/prior/${f}`,
      `forensics:${f}`,
      entries,
    );
  }

  const priorDiffs = await listFilesRecursive(`${FORENSICS}/diffs`);
  for (const f of priorDiffs.sort()) {
    const rel = f.slice(FORENSICS.length + 1);
    await copyInto(
      f,
      `${SNAPSHOT_DIR}/prior_forensics/${rel}`,
      `forensics:${rel}`,
      entries,
    );
  }
  for (const script of ["extract_0906_prompts.sh", "extract_rollback.sh"]) {
    await copyInto(
      `${FORENSICS}/${script}`,
      `${SNAPSHOT_DIR}/prior_forensics/${script}`,
      `forensics:${script}`,
      entries,
    );
  }
}

const evalCaptures = [];
for (const rel of EVAL_CAPTURES_REFERENCED) {
  try {
    const data = await Deno.readFile(`${REPO_ROOT}/${rel}`);
    const digest = await crypto.subtle.digest("SHA-256", data);
    evalCaptures.push({
      path: rel,
      sha256: [...new Uint8Array(digest)].map((b) =>
        b.toString(16).padStart(2, "0")
      ).join(""),
      bytes: data.byteLength,
      note: "left in place, unchanged; not copied",
    });
  } catch {
    evalCaptures.push({
      path: rel,
      sha256: null,
      bytes: null,
      note: "missing",
    });
  }
}

const renders = await renderLocalWorkflows(label);
const git = await gitState();
const images = await imageMetadata();

entries.sort((a, b) => a.path < b.path ? -1 : 1);

const rendersInventory = [];
for (const f of (await listFilesRecursive(`${SNAPSHOT_DIR}/renders`)).sort()) {
  rendersInventory.push(await entryFor(f, "rendered-output", "captured"));
}

const manifest = {
  generator: "provenance/review-workflows/capture_manifest.ts",
  captureTimeUtc: captureTime,
  mode: noSync
    ? "re-render-and-hash-only: preserved copies untouched; origins are recorded in MANIFEST.json"
    : "full-capture",
  durabilityNote:
    "This directory is a working-tree artifact. Git protects it only after a commit is made. At capture time these files are untracked; untracked files are not covered by Git history or by any remote.",
  git: git,
  imageVerification: {
    method:
      "Forensic extractions under /tmp/prompt2pwn-forensics were re-extracted from the pinned images via docker save + manifest.json layer walk and compared byte-for-byte; both matched at capture time.",
    images: images,
  },
  sources: entries,
  rendersOfCurrentLocalSource: renders,
  rendersInventory: rendersInventory,
  renderBuilderArguments: {
    "zoo-light-*":
      "buildZooCodeReviewWorkflow({ target }) from mcp-xai/prompts/zoo_code_review.ts",
    "parallel-deep-*":
      "buildZooParallelCodeReviewWorkflow({ target }) from mcp-xai/prompts/parallel_code_review.ts",
    "parallel-legacy-prompt-*":
      "buildParallelCodeReviewPrompt({ target }) from mcp-xai/prompts/parallel_code_review.ts",
    "post-review-comments-*":
      "buildPostReviewCommentsWorkflow([{ target }]) from mcp-xai/prompts/post_review_comments.ts",
  },
  evalCapturesReferenced: evalCaptures,
  excludedByPolicy: [
    "ctf.ts and ctf_old.ts (unrelated CTF prompt sources, excluded from image copies)",
    "evals capture outputs and results (left in place, referenced by hash)",
  ],
};

await Deno.writeTextFile(
  `${SNAPSHOT_DIR}/${manifestBase}.json`,
  JSON.stringify(manifest, null, 2) + "\n",
);
const manifestHash = await sha256File(`${SNAPSHOT_DIR}/${manifestBase}.json`);
await Deno.writeTextFile(
  `${SNAPSHOT_DIR}/${manifestBase}.sha256`,
  `${manifestHash}  ${manifestBase}.json\n`,
);

console.log(`captured_files=${entries.length}`);
console.log(`renders=${renders.length}`);
console.log(`manifest_sha256=${manifestHash}`);
