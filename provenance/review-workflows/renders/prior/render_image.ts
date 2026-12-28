// Forensic render: build the lightweight workflow from the RECOVERED IMAGE
// source copy and report bytes + SHA-256. Read-only toward the workspace.
const { buildZooCodeReviewWorkflow } = await import(
  "/tmp/prompt2pwn-forensics/app/prompts/zoo_code_review.ts",
);
const rendered = buildZooCodeReviewWorkflow({ target: "origin/main" });
await Deno.writeTextFile(
  "/tmp/prompt2pwn-forensics/rendered_image_workflow.md",
  rendered,
);
const bytes = new TextEncoder().encode(rendered).length;
const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rendered));
const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
console.log(`image_render_bytes=${bytes}`);
console.log(`image_render_sha256=${hex}`);
