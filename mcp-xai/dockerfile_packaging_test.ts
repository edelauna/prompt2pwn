import { assertEquals } from "@std/assert";

const packageDir = new URL(".", import.meta.url);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function relativeToPackage(resolved: string): string {
  if (!resolved.startsWith(packageDir.href)) {
    throw new Error(`Module escapes the package directory: ${resolved}`);
  }
  return resolved.slice(packageDir.href.length);
}

/** Relative static imports declared by a module in this package. */
async function relativeImports(modulePath: string): Promise<string[]> {
  const source = await Deno.readTextFile(new URL(modulePath, packageDir));
  const specs: string[] = [];
  const re = /(?:from|import)\s*["'](\.[^"']+)["']/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) specs.push(match[1]);
  return specs;
}

/**
 * Blocking regression guard for image packaging: every module reachable from
 * server.ts must be COPYed into the image BEFORE `deno cache server.ts`, or a
 * clean build fails. Complements the opt-in Docker build/run smoke test
 * (deno task smoke:docker) with a fast, dependency-free check.
 */
Deno.test("Dockerfile packages the full server.ts module graph before deno cache", async () => {
  const dockerfile = await Deno.readTextFile(new URL("Dockerfile", packageDir));
  const lines = dockerfile.split("\n");

  // 1. Resolve the relative module graph reachable from the entry point.
  const graph = new Set<string>(["server.ts"]);
  const queue = ["server.ts"];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const spec of await relativeImports(current)) {
      const resolved = relativeToPackage(
        new URL(spec, new URL(current, packageDir)).href,
      );
      if (!graph.has(resolved)) {
        graph.add(resolved);
        queue.push(resolved);
      }
    }
  }

  // 2. Collect everything the Dockerfile copies into the image.
  const copiedFiles = new Set<string>();
  let copiedPromptsDir = false;
  for (const line of lines) {
    const copy = line.match(/^COPY\s+(.+)$/);
    if (!copy) continue;
    const parts = copy[1].trim().split(/\s+/);
    parts.pop(); // destination
    for (const src of parts) {
      if (src === "prompts" || src.endsWith("/prompts")) {
        copiedPromptsDir = true;
      } else copiedFiles.add(src);
    }
  }
  const isPackaged = (file: string) =>
    copiedFiles.has(file) ||
    (copiedPromptsDir && file.startsWith("prompts/"));

  const unpackaged = [...graph].filter((file) => !isPackaged(file));
  assertEquals(
    unpackaged,
    [],
    `server.ts module graph files missing from Dockerfile COPY: ${
      unpackaged.join(", ")
    }`,
  );

  // 3. Cache/build ordering: every module must be present before `deno cache`.
  const cacheLineIndex = lines.findIndex((line) =>
    /^RUN\s+/.test(line) && line.includes("deno cache server.ts")
  );
  assertEquals(cacheLineIndex !== -1, true, "deno cache step missing");
  for (const file of graph) {
    const copyLineIndex = lines.findIndex((line) =>
      new RegExp(`^COPY\\s+.*\\b${escapeRegExp(file)}\\b`).test(line) ||
      (file.startsWith("prompts/") && /^COPY\s+.*prompts/.test(line))
    );
    assertEquals(
      copyLineIndex !== -1 && copyLineIndex < cacheLineIndex,
      true,
      `${file} must be COPYed before deno cache server.ts`,
    );
  }

  // 4. The runtime entry point matches the cached module.
  assertEquals(
    lines.some((line) => line.startsWith("CMD") && line.includes("server.ts")),
    true,
    "CMD must run the cached server.ts entry point",
  );
});
