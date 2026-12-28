FROM denoland/deno:alpine

LABEL version="1.0.0"
LABEL org.opencontainers.image.source="https://github.com/edelauna/prompt2pwn"
LABEL org.opencontainers.image.description="MCP XAI Server for prompt2pwn"
WORKDIR /app

# Dependency manifests come first so the dependency cache layer survives
# source-only edits.
COPY deno.json deno.lock ./

# Every module reachable from server.ts must be present BEFORE
# `deno cache server.ts`. dockerfile_packaging_test.ts enforces that this set
# covers the full server.ts module graph.
COPY server.ts ctf.ts parallel_code_review_tool.ts post_pending_review_mutation.ts post_review_comments_prepare_tool.ts post_review_comments_payload_store.ts post_review_comments_tool.ts zoo_code_review_tool.ts zoo_runtime_inspection.ts zoo_runtime_inspection_tool.ts ./
COPY prompts ./prompts

RUN apk add --no-cache curl && deno cache server.ts
EXPOSE 1337

# --allow-read serves the read-only, closed-world inspect_zoo_runtime_state
# helper; state roots are only reachable when a deployment mounts them.
CMD ["deno", "run", "--allow-net", "--allow-env", "--allow-read", "server.ts"]
