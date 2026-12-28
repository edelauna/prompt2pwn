import { assertEquals, assertFalse } from "@std/assert";

const rootDir = new URL("..", import.meta.url);
const config = JSON.parse(
  await Deno.readTextFile(new URL(".mcp.json", rootDir)),
) as {
  mcpServers?: Record<string, {
    type?: string;
    url?: string;
    headers?: Record<string, string>;
    env?: Record<string, string>;
  }>;
};

/**
 * BLOCKING config contract: the project `.mcp.json` must point MCP clients at
 * a host-reachable endpoint (Zoo runs host-side), matching the host port
 * published by docker-compose, and must never carry secrets. The slash-command
 * body must reference the tool by name only — never a transport URL.
 */
Deno.test("project MCP config points at a host-reachable loopback endpoint", () => {
  const search = config.mcpServers?.search;
  assertEquals(search?.type, "http");
  assertEquals(typeof search?.url, "string");
  const url = new URL(search!.url!);
  assertEquals(url.protocol, "http:");
  assertEquals(
    ["127.0.0.1", "localhost"].includes(url.hostname),
    true,
    `endpoint must be host-reachable, got "${url.hostname}" (Docker-internal names only resolve inside the compose network)`,
  );
  assertEquals(url.pathname, "/mcp");
  assertEquals(url.port, "1337");
  assertEquals(url.search, "");
  assertEquals(url.hash, "");
});

Deno.test("endpoint port matches the docker-compose published port mapping", async () => {
  const compose = await Deno.readTextFile(
    new URL("docker-compose.yml", rootDir),
  );
  const serviceIndex = compose.indexOf("  mcp-xai:");
  assertFalse(serviceIndex === -1, "compose must define the mcp-xai service");
  const portsMatch = compose.slice(serviceIndex).match(
    /-\s*"(127\.0\.0\.1):(\d+):(\d+)"/,
  );
  assertFalse(
    portsMatch === null,
    "mcp-xai must publish an explicit loopback host port mapping",
  );
  const url = new URL(config.mcpServers!.search!.url!);
  assertEquals(
    portsMatch![2],
    url.port,
    "published host port must match the MCP endpoint port",
  );
  assertEquals(
    portsMatch![3],
    "1337",
    "container port must match the server's EXPOSED/serve port",
  );
});

Deno.test("project MCP config carries no secrets", () => {
  const raw = JSON.stringify(config);
  assertFalse(
    /authorization|bearer|x-api-key|api[_-]?key|secret|password/i.test(raw),
    `potential secret material found in .mcp.json: ${raw}`,
  );
  assertEquals(config.mcpServers?.search?.headers, {});
  assertEquals(config.mcpServers?.playwright?.env, {});
});

Deno.test("slash command bodies carry no transport URL or endpoint host", async () => {
  for (
    const commandPath of [
      "mcp-xai/commands/parallel-code-review.md",
      "mcp-xai/commands/zoo-code-review.md",
      "mcp-xai/commands/post-review-comments.md",
    ]
  ) {
    const command = await Deno.readTextFile(new URL(commandPath, rootDir));
    assertFalse(/localhost|127\.0\.0\.1|:1337|\bmcp-xai\b/.test(command));
    assertFalse(/https?:\/\/(?!github\.com)/.test(command));
    assertFalse(/(?:token|password|api[_ -]?key)\s*[:=]/i.test(command));
  }
});
