"""Run the pinned trial matrix serially and retain failures for adjudication."""

import argparse
import fcntl
import hashlib
import itertools
import json
from pathlib import Path
import random
import subprocess
import sys
import tarfile

HERE = Path(__file__).resolve().parent
MODEL = "claude-sonnet-5-6"
SEED = 271812


def load_trial_plan(root):
    pilot = json.loads((HERE / "cases.json").read_text())
    renders = json.loads((root / "prompts/manifest.json").read_text())
    checksums = {
        name: digest for digest, name in (
            line.split(maxsplit=1)
            for line in (root / "evidence.sha256").read_text().splitlines()
        )
    }
    cases = pilot["cases"]
    revisions = [pilot["baseline"], pilot["candidate"]]
    if [render["target"] for render in renders] != [case["pr"] for case in cases]:
        raise ValueError("Rendered targets differ from the pinned cases")
    for case, render in zip(cases, renders, strict=True):
        for extension in ("patch", "tar.gz"):
            name = f'evidence/{case["id"]}.{extension}'
            with (root / name).open("rb") as evidence:
                if hashlib.file_digest(evidence, "sha256").hexdigest() != checksums.get(name):
                    raise ValueError(f"Evidence checksum differs for {name}")
        with tarfile.open(root / "evidence" / f'{case["id"]}.tar.gz') as archive:
            archive.next()
            if archive.pax_headers.get("comment") != case["headSha"]:
                raise ValueError(f'Head archive differs for {case["id"]}')
        if [prompt["revision"] for prompt in render["prompts"]] != revisions:
            raise ValueError(f'Prompt revisions differ for {case["id"]}')
        for prompt in render["prompts"]:
            actual = hashlib.sha256((root / "prompts" / prompt["file"]).read_bytes())
            if actual.hexdigest() != prompt["sha256"]:
                raise ValueError(f'Prompt checksum differs for {case["id"]}')
    order = list(itertools.product(range(len(cases)), range(2), range(pilot["trialsPerVariant"])))
    random.Random(SEED).shuffle(order)
    return [
        {
            "trial": f"trial-{index:02}.jsonl",
            "case": cases[case]["id"],
            "variant": variant + 1,
            "repeat": repeat + 1,
            "prompt": renders[case]["prompts"][variant]["file"],
        }
        for index, (case, variant, repeat) in enumerate(order, 1)
    ]


def run_trials(args, plan):
    root = args.root
    trials = root / "trials"
    trials.mkdir(exist_ok=True)
    map_path = root / "judge" / "trial-map.jsonl"
    map_path.parent.mkdir(exist_ok=True)
    with (root / "pilot.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        previous = [json.loads(line) for line in map_path.read_text().splitlines()] if map_path.exists() else []
        expected = [{k: v for k, v in trial.items() if k != "prompt"} for trial in plan]
        if previous != expected[:len(previous)]:
            raise ValueError("The private trial map does not match this plan")
        if previous and not args.continue_existing:
            raise ValueError("An existing trial map requires --continue-existing")
        if set(trials.glob("trial-*.jsonl")) - {trials / trial["trial"] for trial in previous}:
            raise ValueError("Found trial transcripts without matching assignments")

        failed = 0
        with map_path.open("a") as mapping:
            for index in range(len(previous), len(plan)):
                trial = plan[index]
                case = trial["case"]
                mapping.write(json.dumps(expected[index]) + "\n")
                mapping.flush()
                print(f"Starting {index + 1:02}/{len(plan)}", flush=True)
                result = subprocess.run([
                    sys.executable, str(HERE / "run_trial.py"),
                    "--archive", str(root / "evidence" / f"{case}.tar.gz"),
                    "--patch", str(root / "evidence" / f"{case}.patch"),
                    "--prompt", str(root / "prompts" / trial["prompt"]),
                    "--claude", str(args.claude), "--auth-file", str(args.auth_file),
                    "--output", str(trials / trial["trial"]),
                    "--model", MODEL, "--timeout", str(args.timeout),
                ])
                failed += result.returncode != 0
                print(f"Finished {index + 1:02}/{len(plan)} with exit {result.returncode}", flush=True)
        return int(failed != 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--claude", type=Path)
    parser.add_argument("--auth-file", type=Path)
    parser.add_argument("--timeout", type=int, default=540)
    parser.add_argument("--plan-only", action="store_true")
    parser.add_argument("--continue-existing", action="store_true")
    args = parser.parse_args()
    plan = load_trial_plan(args.root)
    if args.plan_only:
        print(f"Verified {len(plan)} assignments across the pinned cases.")
        return
    if not args.claude or not args.auth_file:
        parser.error("running trials requires --claude and --auth-file")
    raise SystemExit(run_trials(args, plan))


if __name__ == "__main__":
    main()
