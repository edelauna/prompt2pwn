const raw = await Deno.readTextFile("served_raw.txt");
const dataLine = raw.split("\n").find((l) => l.startsWith("data: "));
if (!dataLine) throw new Error("no SSE data line in served_raw.txt");
const parsed = JSON.parse(dataLine.slice("data: ".length));
if (parsed.error) throw new Error(`MCP error: ${JSON.stringify(parsed.error)}`);
const served = parsed?.result?.content?.[0]?.text;
if (typeof served !== "string" || served.length === 0) {
  throw new Error("no text in MCP result");
}
await Deno.writeTextFile("captures/served_workflow.md", served);

const { buildZooCodeReviewWorkflow } = await import(
  "../../mcp-xai/prompts/zoo_code_review.ts"
);
const local = buildZooCodeReviewWorkflow({ target: "origin/main" });
await Deno.writeTextFile("captures/current_local_workflow.md", local);

console.log(`served_bytes=${new TextEncoder().encode(served).length}`);
console.log(`local_bytes=${new TextEncoder().encode(local).length}`);
