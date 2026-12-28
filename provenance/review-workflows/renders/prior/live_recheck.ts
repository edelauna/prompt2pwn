// Forensic live recheck: read-only MCP tools/call against the running
// container endpoint. No mutation. Hashes the returned workflow text.
const ENDPOINT = "http://127.0.0.1:1337/mcp";

async function post(body: unknown, sessionId?: string): Promise<{ res: Response; text: string }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  return { res, text };
}

function sseData(text: string): unknown {
  const line = text.split("\n").find((l) => l.startsWith("data: "));
  if (!line) throw new Error(`no SSE data line: ${text.slice(0, 300)}`);
  return JSON.parse(line.slice("data: ".length));
}

const init = await post({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "prompt2pwn-forensics", version: "1.0.0" },
  },
});
const sessionId = init.res.headers.get("mcp-session-id") ?? undefined;
console.log(`init_status=${init.res.status} session=${sessionId ?? "none"}`);

if (sessionId) {
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, sessionId);
}

const call = await post({
  jsonrpc: "2.0",
  id: 2,
  method: "tools/call",
  params: {
    name: "get_zoo_code_review_workflow",
    arguments: { target: "origin/main" },
  },
}, sessionId);
console.log(`call_status=${call.res.status}`);
const parsed = sseData(call.text) as {
  result?: { content?: { type: string; text?: string }[] };
  error?: unknown;
};
if (parsed.error) throw new Error(`MCP error: ${JSON.stringify(parsed.error)}`);
const served = parsed.result?.content?.[0]?.text;
if (typeof served !== "string" || served.length === 0) {
  throw new Error(`no text: ${call.text.slice(0, 300)}`);
}
await Deno.writeTextFile("/tmp/prompt2pwn-forensics/live_recheck_workflow.md", served);
const bytes = new TextEncoder().encode(served).length;
const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(served));
const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
console.log(`live_served_bytes=${bytes}`);
console.log(`live_served_sha256=${hex}`);
