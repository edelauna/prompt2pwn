FROM denoland/deno:alpine

LABEL version="1.0.0"
LABEL org.opencontainers.image.source="https://github.com/edelauna/prompt2pwn"
LABEL org.opencontainers.image.description="MCP XAI Server for prompt2pwn"
WORKDIR /app
COPY deno.json deno.lock server.ts ctf.ts parallel_code_review_tool.ts zoo_code_review_tool.ts zoo_runtime_inspection.ts zoo_runtime_inspection_tool.ts post_pending_review_mutation.ts post_review_comments_payload_store.ts post_review_comments_prepare_tool.ts post_review_comments_tool.ts ./
COPY prompts ./prompts
RUN apk add --no-cache curl && deno cache server.ts
EXPOSE 1337

CMD ["deno", "run", "--allow-net", "--allow-env", "--allow-read", "server.ts"]
