import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [output, baseline, candidate, ...targets] = Deno.args;
if (
  !output || !baseline || !candidate || targets.length === 0 ||
  ![baseline, candidate].every((revision) => /^[a-f0-9]{40}$/.test(revision))
) {
  throw new Error(
    "Usage: render.ts OUTPUT BASELINE_SHA CANDIDATE_SHA PR_URL [PR_URL ...]",
  );
}

const repository = fileURLToPath(new URL("../../", import.meta.url));
const files = ["parallel_code_review.ts", "zoo_review_policy.ts"];
const encoder = new TextEncoder();

async function readModule(
  revision: string,
  filename: string,
): Promise<Uint8Array> {
  const result = await new Deno.Command("git", {
    cwd: repository,
    args: ["show", `${revision}:mcp-xai/prompts/${filename}`],
    stderr: "piped",
  }).output();
  if (!result.success) {
    throw new Error(new TextDecoder().decode(result.stderr).trim());
  }
  return new Uint8Array(result.stdout);
}

async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(
    new Uint8Array(bytes),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

const temporary = await Deno.makeTempDir({ prefix: "parallel-review-render-" });
try {
  const renderers = await Promise.all(
    [baseline, candidate].map(async (revision, index) => {
      const directory = join(temporary, String(index));
      await Deno.mkdir(directory);
      for (const file of files) {
        await Deno.writeFile(
          join(directory, file),
          await readModule(revision, file),
        );
      }
      const module = await import(
        pathToFileURL(join(directory, files[0])).href
      );
      return {
        revision,
        render: module.buildZooParallelCodeReviewWorkflow as (
          input: { target: string },
        ) => string,
      };
    }),
  );

  const cases = await Promise.all(targets.map(async (target, index) => {
    const prompts = await Promise.all(
      renderers.map(async ({ revision, render }, variant) => {
        const text = render({ target });
        return {
          revision,
          text,
          file: `case-${index + 1}-variant-${variant + 1}.md`,
          sha256: await digest(text),
        };
      }),
    );
    if (prompts[0].sha256 === prompts[1].sha256) {
      throw new Error(
        `Both revisions rendered identical prompts for ${target}`,
      );
    }
    return { target, prompts };
  }));

  await Deno.mkdir(output);
  for (const { prompts } of cases) {
    for (const { file, text } of prompts) {
      await Deno.writeTextFile(join(output, file), text);
    }
  }
  const manifest = cases.map(({ target, prompts }) => ({
    target,
    prompts: prompts.map(({ file, revision, sha256 }) => ({
      file,
      revision,
      sha256,
    })),
  }));
  await Deno.writeTextFile(
    join(output, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
} finally {
  await Deno.remove(temporary, { recursive: true });
}
