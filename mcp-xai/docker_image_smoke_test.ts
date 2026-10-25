import { assertEquals, assertStringIncludes } from "@std/assert";

const packageDir = new URL(".", import.meta.url).pathname;
const IMAGE = "prompt2pwn-mcp-xai:smoke";
const CONTAINER = "mcp-xai-smoke-test";

async function run(
  cmd: string[],
  opts: { cwd?: string } = {},
): Promise<{ success: boolean; stdout: string; stderr: string }> {
  const command = new Deno.Command(cmd[0], {
    args: cmd.slice(1),
    cwd: opts.cwd,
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

async function dockerAvailable(): Promise<boolean> {
  try {
    return (await run(["docker", "version", "--format", "{{.Server.Version}}"]))
      .success;
  } catch {
    return false;
  }
}

// Opt-in heavy smoke: a --no-cache image build plus a live container probe.
// Runs only when Docker is available AND MCP_XAI_DOCKER_SMOKE=1 (see the
// `smoke:docker` task in deno.json); the always-on packaging contract lives in
// dockerfile_packaging_test.ts.
const smokeEnabled = Deno.env.get("MCP_XAI_DOCKER_SMOKE") === "1";
const shouldRun = smokeEnabled && await dockerAvailable();

function freePort(): number {
  for (let attempt = 0; attempt < 25; attempt++) {
    const port = 21_000 + Math.floor(Math.random() * 9_000);
    try {
      const listener = Deno.listen({ port });
      listener.close();
      return port;
    } catch {
      // port busy; try another
    }
  }
  throw new Error("no free port found for the smoke container");
}

async function postJson(
  url: string,
  body: unknown,
  sessionId?: string,
): Promise<{ status: number; json: unknown; sessionId?: string }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
  };
  if (sessionId) headers["mcp-session-id"] = sessionId;
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  let json: unknown = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("data: ")) {
      try {
        json = JSON.parse(line.slice(6));
      } catch {
        // keep scanning SSE lines
      }
    }
  }
  if (json === null && text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return {
    status: response.status,
    json,
    sessionId: response.headers.get("mcp-session-id") ?? undefined,
  };
}

Deno.test({
  name:
    "clean Docker image build runs the production MCP entry point end to end",
  ignore: !shouldRun,
  fn: async () => {
    // 1. Clean (cache-free) build: proves every module server.ts needs is
    // COPYed before `deno cache server.ts`.
    const build = await run([
      "docker",
      "build",
      "--no-cache",
      "-t",
      IMAGE,
      packageDir,
    ]);
    assertEquals(
      build.success,
      true,
      `docker build failed:\n${build.stderr.slice(-4_000)}`,
    );

    const port = freePort();
    const healthUrl = `http://127.0.0.1:${port}/mcp/health`;
    const endpoint = `http://127.0.0.1:${port}/mcp`;
    try {
      const started = await run([
        "docker",
        "run",
        "-d",
        "--rm",
        "--name",
        CONTAINER,
        "-p",
        `127.0.0.1:${port}:1337`,
        "-e",
        "XAI_API_KEY=dummy-smoke-key",
        IMAGE,
      ]);
      assertEquals(
        started.success,
        true,
        `docker run failed:\n${started.stderr}`,
      );

      // 2. Production entry point becomes healthy on the published port.
      let healthy = false;
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        try {
          const response = await fetch(healthUrl, {
            signal: AbortSignal.timeout(2_000),
          });
          if (
            response.status === 200 && (await response.text()).trim() === "OK"
          ) {
            healthy = true;
            break;
          }
        } catch {
          // container not accepting traffic yet
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      assertEquals(healthy, true, "container never became healthy");

      // 3. Full MCP handshake against the production HTTP transport.
      const init = await postJson(endpoint, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "smoke-client", version: "1.0.0" },
        },
      });
      assertEquals(
        init.status,
        200,
        `initialize failed: ${JSON.stringify(init.json)}`,
      );
      const sessionId = init.sessionId;
      await postJson(endpoint, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }, sessionId);

      const listed = await postJson(endpoint, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      }, sessionId);
      assertEquals(listed.status, 200);
      const toolNames = (
        (listed.json as { result?: { tools?: Array<{ name: string }> } })
          ?.result?.tools ?? []
      ).map((tool) => tool.name);
      assertEquals(
        toolNames.includes("get_parallel_code_review_workflow"),
        true,
        `workflow tool missing from production image tools/list: ${
          toolNames.join(", ")
        }`,
      );
      assertEquals(
        toolNames.includes("get_zoo_code_review_workflow"),
        true,
        `lightweight review tool missing from production image tools/list: ${
          toolNames.join(", ")
        }`,
      );
      assertEquals(
        toolNames.includes("prepare_post_review_comments_payload"),
        true,
        `pending-review staging tool missing from production image tools/list: ${
          toolNames.join(", ")
        }`,
      );

      // 4. The packaged tool actually executes inside the image, including
      // PR-tail canonicalization.
      const called = await postJson(endpoint, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "get_parallel_code_review_workflow",
          arguments: {
            target: "https://github.com/example/project/pull/9/checks",
          },
        },
      }, sessionId);
      assertEquals(called.status, 200);
      const callResult =
        (called.json as { result?: { content?: Array<{ text?: string }> } })
          ?.result;
      const text = callResult?.content?.[0]?.text ?? "";
      assertStringIncludes(text, "# Zoo Code sequential multi-review workflow");
      assertStringIncludes(
        text,
        "- Target: `https://github.com/example/project/pull/9`",
      );

      // 5. The lightweight review tool also executes inside the image,
      // including PR-tail canonicalization.
      const lightTool = await postJson(endpoint, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "get_zoo_code_review_workflow",
          arguments: {
            target: "https://github.com/example/project/pull/9/files",
          },
        },
      }, sessionId);
      assertEquals(lightTool.status, 200);
      const lightResult =
        (lightTool.json as { result?: { content?: Array<{ text?: string }> } })
          ?.result;
      const lightText = lightResult?.content?.[0]?.text ?? "";
      assertStringIncludes(
        lightText,
        "# Zoo Code lightweight single-parent review workflow",
      );
      assertStringIncludes(
        lightText,
        "- Target: `https://github.com/example/project/pull/9`",
      );

      // 6. The pending-review payload route is reachable through the
      // published port (the host helper's path) and answers generically:
      // bearer-token authorized, single-use, no content echoed on failure.
      const payloadUrl =
        `http://127.0.0.1:${port}/internal/pending-review-payload`;
      const wrongMethod = await fetch(payloadUrl, { method: "GET" });
      assertEquals(wrongMethod.status, 405);
      await wrongMethod.body?.cancel();

      const badShape = await postJson(payloadUrl, { nope: true });
      assertEquals(badShape.status, 400);

      const unknownToken = await postJson(payloadUrl, {
        token: "f".repeat(64),
      });
      assertEquals(unknownToken.status, 404);
      assertEquals(
        JSON.stringify(unknownToken.json).includes("example"),
        false,
        "the 404 must not echo staged content",
      );
    } finally {
      await run(["docker", "rm", "-f", CONTAINER]);
      await run(["docker", "rmi", "-f", IMAGE]);
    }
  },
});
