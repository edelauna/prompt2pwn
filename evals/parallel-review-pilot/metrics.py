"""Extract process metrics from Claude Code JSONL without printing findings."""

import argparse
from collections import Counter
import json
from pathlib import Path

TOKEN_FIELDS = (
    "inputTokens",
    "cacheCreationInputTokens",
    "cacheReadInputTokens",
    "outputTokens",
)


def trial_metrics(path):
    final = None
    tools = Counter()
    delegations = []
    with path.open() as transcript:
        for line in transcript:
            event = json.loads(line)
            if event.get("type") == "result":
                final = event
            if event.get("type") != "assistant":
                continue
            for block in event.get("message", {}).get("content", []):
                if block.get("type") != "tool_use":
                    continue
                name = block["name"]
                tools[name] += 1
                if name in ("Agent", "Task"):
                    args = block.get("input", {})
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
    return {
        **report,
        "status": "error" if final.get("is_error") else final.get("subtype"),
        "model_tokens": tokens,
        "reported_cost_usd": final.get("total_cost_usd"),
        "elapsed_ms": final.get("duration_ms"),
        "permission_denials": len(final.get("permission_denials", [])),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("transcript", type=Path, nargs="+")
    args = parser.parse_args()
    print(json.dumps([trial_metrics(path) for path in args.transcript], indent=2))


if __name__ == "__main__":
    main()
