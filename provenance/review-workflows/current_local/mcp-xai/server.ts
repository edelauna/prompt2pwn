import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPTransport } from "@hono/mcp";
import { Context, Hono } from "hono";
import { z } from "zod";
import {
  CTF_DEFAULT_DOMAINS,
  CTF_DOMAIN_PRESETS,
  extractGuideSection,
} from "./ctf.ts";
import { buildParallelCodeReviewPrompt } from "./prompts/parallel_code_review.ts";
import { POST_REVIEW_COMMENTS_PROMPT } from "./prompts/post_review_comments.ts";
import { registerParallelCodeReviewWorkflowTool } from "./parallel_code_review_tool.ts";
import { registerPreparePostReviewCommentsTool } from "./post_review_comments_prepare_tool.ts";
import { registerPostReviewCommentsWorkflowTool } from "./post_review_comments_tool.ts";
import {
  consumePendingReviewPayload,
  PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH,
  PENDING_REVIEW_PAYLOAD_MAX_REQUEST_BODY_CHARS,
  PENDING_REVIEW_PAYLOAD_TOKEN_PATTERN,
} from "./post_review_comments_payload_store.ts";
import { registerZooCodeReviewWorkflowTool } from "./zoo_code_review_tool.ts";
import { registerZooRuntimeInspectionTool } from "./zoo_runtime_inspection_tool.ts";

const PORT = Deno.env.get("PORT") || "1337";
const MODEL = Deno.env.get("MODEL") || "grok-4-1-fast-reasoning";
const FETCH_TIMEOUT_MS = 60_000;

interface JSONSchema {
  type?: string;
  description?: string;
  properties?: Record<string, JSONSchema>;
  required?: string[];
  items?: JSONSchema;
  additionalProperties?: boolean;
}

interface Tool {
  name: string;
  description: string;
  inputSchema: JSONSchema;
}

function jsonSchemaToZod(schema: JSONSchema): z.ZodTypeAny {
  const desc = schema.description || "";
  switch (schema.type) {
    case "string":
      return z.string().describe(desc);
    case "boolean":
      return z.boolean().describe(desc);
    case "integer":
      return z.number().int().describe(desc);
    case "number":
      return z.number().describe(desc);
    case "array":
      return z.array(schema.items ? jsonSchemaToZod(schema.items) : z.any())
        .describe(desc);
    case "object": {
      const schemaProps = schema.properties || {};
      const requiredKeys = schema.required || [];
      const objProps: Record<string, z.ZodTypeAny> = {};
      for (const [key, propSchema] of Object.entries(schemaProps)) {
        let propZod = jsonSchemaToZod(propSchema);
        if (!requiredKeys.includes(key)) {
          propZod = propZod.optional();
        }
        objProps[key] = propZod;
      }
      const obj = z.object(objProps).describe(desc);
      return schema.additionalProperties === false
        ? obj.strict()
        : obj.passthrough();
    }
    default:
      return z.any().describe(desc);
  }
}

const API_KEY = Deno.env.get("XAI_API_KEY");
if (!API_KEY) {
  console.warn(
    "XAI_API_KEY not set; web_search, twitter_search and ctf_recon_search tools will fail",
  );
}

const SOURCEGRAPH_TOKEN = Deno.env.get("SOURCEGRAPH_TOKEN");
if (!SOURCEGRAPH_TOKEN) {
  console.warn(
    "SOURCEGRAPH_TOKEN not set; Sourcegraph tools will be unavailable",
  );
}

let sgTools: Tool[] = [];
if (SOURCEGRAPH_TOKEN) {
  sgTools = await loadSgTools();
}

async function callXaiApi(
  query: string,
  toolType: string,
  chat_history: Array<{ role: string; content: string }> = [],
  options: {
    allowed_domains?: string[];
    excluded_domains?: string[];
    allowed_x_handles?: string[];
    excluded_x_handles?: string[];
    from_date?: string;
    to_date?: string;
    enable_image_understanding?: boolean;
    enable_video_understanding?: boolean;
  } = {},
) {
  const response = await fetch("https://api.x.ai/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${API_KEY}`,
    },
    body: JSON.stringify({
      model: MODEL,
      input: [
        ...chat_history,
        {
          role: "user",
          content: query,
        },
      ],
      tools: [
        {
          type: toolType,
          ...options,
        },
      ],
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`API error: ${response.status} ${response.statusText}`);
  }

  // response.json() has no built-in timeout — if the server stalls mid-body
  // this hangs indefinitely. Race it against the same timeout budget.
  const data = await Promise.race([
    response.json(),
    new Promise((_, reject) =>
      setTimeout(
        () =>
          reject(
            new Error(`xAI body read timed out after ${FETCH_TIMEOUT_MS}ms`),
          ),
        FETCH_TIMEOUT_MS,
      )
    ),
  ]);
  return data;
}

async function loadSgTools(): Promise<Tool[]> {
  if (!SOURCEGRAPH_TOKEN) return [];
  try {
    const toolsListBody = JSON.stringify({
      jsonrpc: "2.0",
      id: "tools-list",
      method: "tools/list",
    });
    const resp = await fetch("https://sourcegraph.com/.api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `token ${SOURCEGRAPH_TOKEN}`,
      },
      body: toolsListBody,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!resp.ok) throw new Error(`Fetch tools failed: ${resp.status}`);
    const text = await resp.text();
    const lines = text.split("\n");
    let jsonData = null;
    for (const line of lines) {
      if (line.startsWith("data: ")) {
        jsonData = line.slice(6);
        break;
      }
    }
    if (!jsonData) throw new Error("No data in response");
    const data = JSON.parse(jsonData);
    const tools = data.result?.tools || [];
    console.log(`Loaded ${tools.length} Sourcegraph tools`);
    return tools;
  } catch (e) {
    console.error("Failed to load Sourcegraph tools:", e);
    return [];
  }
}

// Shared chat_history schema used across all xAI tools
const chatHistorySchema = z.array(
  z.object({ role: z.string(), content: z.string() }),
).max(50).optional().default([]).describe("Previous chat messages for context");

// SDK 1.x: McpServer can only be connected to one transport at a time.
// Create a fresh instance per request so concurrent connections don't collide.
// Exported so integration tests can exercise the real registration path
// (including the parallel-code-review workflow tool) over an in-memory
// transport without starting the HTTP server.
export function createMcpServer(): McpServer {
  const mcpServer = new McpServer({
    name: "xai-server",
    version: "0.1.0",
    description:
      "MCP server providing web search and X (Twitter) search tools powered by xAI API",
  });

  mcpServer.registerTool(
    "web_search",
    {
      description:
        "Perform web searches to gather current information, research topics, or browse the internet. Use this tool when you need real-time data, recent news, or information not available in your training data. Supports domain filtering and image analysis.",
      inputSchema: z.object({
        query: z.string().describe(
          "The search query for web research. Use specific keywords and be clear about what information you need.",
        ),
        chat_history: chatHistorySchema,
        allowed_domains: z.array(z.string()).max(5).optional().describe(
          "Only search within specific domains (max 5)",
        ),
        excluded_domains: z.array(z.string()).max(5).optional().describe(
          "Exclude specific domains from search (max 5)",
        ),
        enable_image_understanding: z.boolean().optional().describe(
          "Enable analysis of images found during browsing",
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({
      query,
      chat_history = [],
      allowed_domains,
      excluded_domains,
      enable_image_understanding,
    }: {
      query: string;
      chat_history?: Array<{ role: string; content: string }>;
      allowed_domains?: string[];
      excluded_domains?: string[];
      enable_image_understanding?: boolean;
    }) => {
      try {
        const result = await callXaiApi(query, "web_search", chat_history, {
          allowed_domains,
          excluded_domains,
          enable_image_understanding,
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${(error as Error).message}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  mcpServer.registerTool(
    "twitter_search",
    {
      description:
        "Search for discussions and posts on X (formerly Twitter). Use this tool to find real-time conversations, opinions, and trending topics on social media.",
      inputSchema: z.object({
        query: z.string().describe(
          "The search query for X (Twitter) discussions. Include keywords, hashtags, or usernames to find relevant posts.",
        ),
        chat_history: chatHistorySchema,
        allowed_x_handles: z.array(z.string()).max(10).optional().describe(
          "Only consider posts from specific X handles (max 10)",
        ),
        excluded_x_handles: z.array(z.string()).max(10).optional().describe(
          "Exclude posts from specific X handles (max 10)",
        ),
        from_date: z.string().optional().describe(
          "Start date for search range (ISO8601 format)",
        ),
        to_date: z.string().optional().describe(
          "End date for search range (ISO8601 format)",
        ),
        enable_image_understanding: z.boolean().optional().describe(
          "Enable analysis of images in posts",
        ),
        enable_video_understanding: z.boolean().optional().describe(
          "Enable analysis of videos in posts",
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({
      query,
      chat_history = [],
      allowed_x_handles,
      excluded_x_handles,
      from_date,
      to_date,
      enable_image_understanding,
      enable_video_understanding,
    }: {
      query: string;
      chat_history?: Array<{ role: string; content: string }>;
      allowed_x_handles?: string[];
      excluded_x_handles?: string[];
      from_date?: string;
      to_date?: string;
      enable_image_understanding?: boolean;
      enable_video_understanding?: boolean;
    }) => {
      try {
        const result = await callXaiApi(query, "x_search", chat_history, {
          allowed_x_handles,
          excluded_x_handles,
          from_date,
          to_date,
          enable_image_understanding,
          enable_video_understanding,
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${(error as Error).message}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  mcpServer.registerPrompt(
    "ctf_recon_guide",
    {
      description:
        "CTF challenge recon and threat modelling methodology. For best results call phase-by-phase: Pass 1 — orientation+source-review+hypothesis (map target, pick bug class, define first experiment). Pass 2 — branch-control (declare primitive/sink/join/falsifier before running anything). Pass 3 — confirm (3 experiments max, 60s each; no chains yet). Pass 4 — instrumentation (boundary capture and harness). Pass 5 — chain (only if branch survives). Pass 6 — stuck+knowledge-base (only after local model exhausted). Use 'all' only for a quick broad overview.",
      argsSchema: {
        phase: z.preprocess(
          (v: unknown) => (v === "" ? undefined : v),
          z.enum([
            "all",
            "orientation",
            "o",
            "source-review",
            "sr",
            "hypothesis",
            "h",
            "branch-control",
            "bc",
            "confirm",
            "c",
            "instrumentation",
            "i",
            "chain",
            "ch",
            "stuck",
            "st",
            "fresh-source-review",
            "fsr",
            "assumption-inversion",
            "ai",
            "state",
            "s",
            "knowledge-base",
            "kb",
            "writeup-comparison",
            "wc",
            "infrastructure",
            "infra",
          ]).optional(),
        ).describe(
          "Which phase to return. Shortcuts: o=orientation, sr=source-review, h=hypothesis, bc=branch-control, c=confirm, i=instrumentation, ch=chain, st=stuck, fsr=fresh-source-review, ai=assumption-inversion, s=state, kb=knowledge-base, wc=writeup-comparison, infra=infrastructure. Defaults to 'all'.",
        ),
        context: z.string().optional().describe(
          "Additional context to include — e.g. challenge description, file contents, current state, or a specific question. Appended after the guide section.",
        ),
      },
    },
    ({ phase = "all", context }: { phase?: string; context?: string }) => ({
      messages: [{
        role: "user",
        content: {
          type: "text",
          text: context
            ? `${extractGuideSection(phase)}\n\n---\n\n${context}`
            : extractGuideSection(phase),
        },
      }],
    }),
  );

  mcpServer.registerTool(
    "ctf_recon_search",
    {
      description:
        "Web search pre-configured for CTF knowledge bases. Use this instead of generic web_search when researching vulnerability techniques, payloads, CVEs, or CTF writeups. The 'category' parameter selects the right knowledge base domain set automatically.",
      inputSchema: z.object({
        query: z.string().describe(
          "Search query. Be specific: include the vulnerability class, tech stack, and version if known. E.g. 'Jinja2 SSTI sandbox escape filter bypass' or 'nginx 1.19.0 path traversal CVE'.",
        ),
        chat_history: chatHistorySchema,
        category: z.enum([
          "payloads",
          "writeups",
          "cve",
          "cloud",
          "browser",
        ]).optional().describe(
          "Knowledge base category. 'payloads': PayloadsAllTheThings + HackTricks + PortSwigger. 'writeups': CTFtime + Medium + GitHub. 'cve': NVD + ExploitDB + GitHub. 'cloud': hackingthe.cloud + cloud.hacktricks.xyz. 'browser': MDN + PortSwigger + HackTricks. Defaults to a general CTF set.",
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({
      query,
      chat_history = [],
      category,
    }: {
      query: string;
      chat_history?: Array<{ role: string; content: string }>;
      category?: string;
    }) => {
      try {
        const allowed_domains = category
          ? CTF_DOMAIN_PRESETS[category]
          : CTF_DEFAULT_DOMAINS;
        const result = await callXaiApi(query, "web_search", chat_history, {
          allowed_domains,
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${(error as Error).message}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  registerParallelCodeReviewWorkflowTool(mcpServer);
  registerPostReviewCommentsWorkflowTool(mcpServer);
  registerPreparePostReviewCommentsTool(mcpServer);
  registerZooCodeReviewWorkflowTool(mcpServer);
  registerZooRuntimeInspectionTool(mcpServer);

  mcpServer.registerPrompt(
    "parallel_code_review",
    {
      description:
        "Orchestrate a parallel multi-agent code review of either (a) the current local branch diffed against a base ref, or (b) a remote GitHub PR. Pass a branch/ref (e.g. 'main', 'origin/main') for local mode, or a PR URL (https://github.com/owner/repo/pull/N) for remote mode — in remote mode the orchestrator stashes local work, checks out the PR via 'gh pr checkout --detach' (cloning to a temp dir if the PR is on a different repo than the cwd), runs the review, then restores the original branch and stash. Launches 15 specialized reviewer subagents (code-clarity, correctness-contract, security-privacy, scope-drift, best-practices, performance, test-quality, mutation-resistance, documentation, dead-code, llm-security, history-regression, observability, state-mutation-safety, scope-and-structure) in parallel and produces one deduplicated, severity-ranked report. Reviewers ground claims using the MCP search tools (sourcegraph_*, web_search, ctf_recon_search). Output-only — does not post back to the PR.",
      argsSchema: {
        target: z.string().optional().describe(
          "Either a base branch/ref to diff the local branch against (e.g. 'main', 'origin/main'), or a GitHub PR URL (https://github.com/owner/repo/pull/N). Defaults to 'origin/main'. Accepts the legacy 'base' arg as a fallback.",
        ),
        base: z.string().optional().describe(
          "Deprecated alias for 'target'. Kept for back-compat with positional invocation.",
        ),
        goal: z.string().optional().describe(
          "Original task goal / prompt that motivated these changes. Required by the scope-drift reviewer — if omitted, the orchestrator infers it from commit messages (local) or PR title/body (PR mode).",
        ),
        focus: z.string().optional().describe(
          "Optional comma-separated list of reviewers to force-include (e.g. 'security-privacy,llm-security,correctness-contract'). Adds to the auto-selected set.",
        ),
      },
    },
    (
      args: {
        target?: string;
        base?: string;
        goal?: string;
        focus?: string;
      },
    ) => ({
      messages: [{
        role: "user",
        content: {
          type: "text",
          text: buildParallelCodeReviewPrompt(args),
        },
      }],
    }),
  );

  mcpServer.registerPrompt(
    "post_review_comments",
    {
      description:
        "Companion to /ws-code-review for PR review mode. After a code review, drafts inline GitHub comments from the review findings and posts them as a pending review so you can finalize in the GitHub UI. The model infers owner, repo, and PR number from the review conversation context.",
      argsSchema: {},
    },
    () => ({
      messages: [{
        role: "user",
        content: {
          type: "text",
          text: POST_REVIEW_COMMENTS_PROMPT,
        },
      }],
    }),
  );

  for (const tool of sgTools) {
    const zodSchema = jsonSchemaToZod(tool.inputSchema);
    mcpServer.registerTool(`sourcegraph_${tool.name}`, {
      description: tool.description,
      inputSchema: zodSchema,
      annotations: { readOnlyHint: true },
    }, async (input: Record<string, unknown>) => {
      try {
        const callBody = JSON.stringify({
          jsonrpc: "2.0",
          id: `sg-call-${tool.name}`,
          method: "tools/call",
          params: { name: tool.name, arguments: input },
        });
        const resp = await fetch("https://sourcegraph.com/.api/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `token ${SOURCEGRAPH_TOKEN}`,
          },
          body: callBody,
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!resp.ok) throw new Error(`Tool call failed: ${resp.status}`);
        // deno-lint-ignore no-explicit-any
        const content: any[] = [];
        const reader = resp.body?.getReader();
        if (!reader) throw new Error("No body");
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            if (line.startsWith("data: ")) {
              try {
                const dataStr = line.slice(6);
                const data = JSON.parse(dataStr);
                if (data.result && data.result.content) {
                  content.push(...data.result.content);
                }
              } catch {
                // Ignore parsing errors for individual lines
              }
            }
          }
        }
        return {
          content,
        };
      } catch (e) {
        return {
          content: [{
            type: "text",
            text: `Error calling sourcegraph_${tool.name}: ${
              (e as Error).message
            }`,
          }],
          isError: true,
        };
      }
    });
  }

  return mcpServer;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Payload-consumption route for the installed pending-review mutation
 * helper. The main listener binds 0.0.0.0 and Docker publishes it, so the
 * helper (running on the host) cannot be given a container-loopback URL; a
 * separate 127.0.0.1 listener inside the container would be unreachable from
 * the host. Retrieval is therefore authorized by the opaque single-use token
 * alone (bearer). That is the honest threat model: a staged payload is inert
 * data with no credentials and no GitHub authority, so a live token only
 * lets its holder read the staged comments once. Responses are generic and
 * never echo staged content.
 */
function pendingReviewPayloadHandler(c: Context): Promise<Response> | Response {
  if (c.req.method !== "POST") {
    return c.text("method not allowed", 405);
  }
  const contentLength = Number(c.req.header("content-length") ?? "0");
  if (
    Number.isFinite(contentLength) &&
    contentLength > PENDING_REVIEW_PAYLOAD_MAX_REQUEST_BODY_CHARS
  ) {
    return c.text("request body too large", 413);
  }
  return c.req.text().then((body) => {
    if (body.length > PENDING_REVIEW_PAYLOAD_MAX_REQUEST_BODY_CHARS) {
      return c.text("request body too large", 413);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return c.text("bad request", 400);
    }
    if (
      !isPlainObject(parsed) || Object.keys(parsed).length !== 1 ||
      typeof parsed.token !== "string" ||
      !PENDING_REVIEW_PAYLOAD_TOKEN_PATTERN.test(parsed.token)
    ) {
      return c.text("bad request", 400);
    }
    const document = consumePendingReviewPayload(parsed.token);
    if (document === undefined) {
      return c.text("unknown, spent, or expired token", 404);
    }
    return c.json({ document });
  });
}

/**
 * Builds the production HTTP app. Exported so integration tests exercise the
 * real routing (MCP transport, health check, and the pending-review payload
 * route) without binding ports.
 */
export function createApp(): Hono {
  const app = new Hono();

  app.all("/mcp", async (c: Context) => {
    const transport = new StreamableHTTPTransport();
    await createMcpServer().connect(transport);
    return transport.handleRequest(c);
  });

  app.get("/mcp/health", (c: Context) => c.text("OK"));

  app.all(PENDING_REVIEW_PAYLOAD_ENDPOINT_PATH, pendingReviewPayloadHandler);

  return app;
}

// Long-running startup only happens when this module is the entry point.
// Importing the module (e.g. from tests) must not bind ports or serve traffic.
if (import.meta.main) {
  console.log("Starting MCP server...");
  console.log(`Starting HTTP server on 0.0.0.0:${PORT}`);
  Deno.serve({ hostname: "0.0.0.0", port: parseInt(PORT) }, createApp().fetch);
  console.log(`xAI MCP server running on port ${PORT}`);
}
