"""Extract process metrics from Claude Code JSONL without printing findings."""

import argparse
from collections import Counter
import json
import posixpath
from pathlib import Path

REVIEW_TOOLS = {"Read", "Glob", "Grep", "Agent", "Task"}
TOKEN_FIELDS = (
    "inputTokens",
    "cacheCreationInputTokens",
    "cacheReadInputTokens",
    "outputTokens",
)


def trial_metrics(path, expected_model=None):
    final = None
    initial = None
    external_reads = set()
    tools = Counter()
    delegations = []
    with path.open() as transcript:
        for line in transcript:
            event = json.loads(line)
            if event.get("type") == "system" and event.get("subtype") == "init":
                initial = event
            if event.get("type") == "result":
                final = event
            if event.get("type") != "assistant":
                continue
            for block in event.get("message", {}).get("content", []):
                if block.get("type") != "tool_use":
                    continue
                name = block["name"]
                tools[name] += 1
                args = block.get("input", {})
                if name in {"Read", "Glob", "Grep"}:
                    requested = args.get("file_path") or args.get("path") or "."
                    normalized = posixpath.normpath(posixpath.join("/case", requested))
                    if normalized != "/case" and not normalized.startswith("/case/"):
                        external_reads.add(block["id"])
                if name in ("Agent", "Task"):
                    delegations.append({
                        "description": args.get("description"),
                        "agent_type": args.get("subagent_type"),
                        "parent_tool_use_id": event.get("parent_tool_use_id"),
                    })

    report = {"trial": path.stem, "tool_calls": dict(tools), "delegations": delegations}
    if final is None:
        return {**report, "status": "incomplete"}

    models = list(final.get("modelUsage", {}).values())
    tokens = {
        field: sum(usage.get(field, 0) for usage in models)
        for field in TOKEN_FIELDS
    } if models else None
    denied_ids = {
        denial["tool_use_id"] for denial in final.get("permission_denials", [])
    }
    audit = {
        "expected_model": bool(initial and (
            expected_model is None or (
                initial.get("model") == expected_model
                and set(final.get("modelUsage", {})) == {expected_model}
            )
        )),
        "restricted_tools": bool(initial and set(initial.get("tools", [])) <= REVIEW_TOOLS and set(tools) <= REVIEW_TOOLS),
        "no_mcp_servers": bool(initial and initial.get("mcp_servers") == []),
        "no_external_file_reads": not (external_reads - denied_ids),
        "no_web_searches": not any(model.get("webSearchRequests", 0) for model in models),
    }
    return {
        **report,
        "audit": audit,
        "status": "error" if final.get("is_error") else final.get("subtype"),
        "model_tokens": tokens,
        "reported_cost_usd": final.get("total_cost_usd"),
        "elapsed_ms": final.get("duration_ms"),
        "permission_denials": len(final.get("permission_denials", [])),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("transcript", type=Path, nargs="+")
    parser.add_argument("--expected-model")
    args = parser.parse_args()
    print(json.dumps([
        trial_metrics(path, args.expected_model) for path in args.transcript
    ], indent=2))


if __name__ == "__main__":
    main()
