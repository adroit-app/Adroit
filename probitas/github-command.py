#!/usr/bin/env python3
"""A deterministic gh process fixture; no account, config, or token is read."""
import json
import os
import sys
import time
from pathlib import Path

folder = Path(os.environ["ADROIT_GH_FIXTURE"])
args = sys.argv[1:]


def event(phase):
    with (folder / "gh-calls.jsonl").open("a", encoding="utf-8") as output:
        output.write(json.dumps({"phase": phase, "args": args, "host": os.environ.get("GH_HOST"), "pid": os.getpid()}) + "\n")


event("call")
if os.environ.get("GH_HOST") != "github.com":
    event("wrong-host")
    sys.exit(2)
if args == ["api", "user", "--jq", ".login", "--cache", "300s"]:
    print("FixtureUser")
elif args == ["api", "user/orgs", "--paginate", "--jq", ".[].login", "--cache", "300s"]:
    print("Team\nSlow")
elif len(args) == 7 and args[:2] == ["repo", "list"] and args[3:] == ["--limit", "1000", "--json", "name,description"]:
    owner = args[2]
    if owner == "Timeout":
        event("waiting")
        while True:
            time.sleep(0.02)
    if owner == "Slow" and (folder / "gh-block-Slow").exists():
        event("waiting")
        while not (folder / "gh-allow-Slow").exists():
            time.sleep(0.02)
    result = [{"name": "fast", "description": "A gated remote repository"}] if owner == "Slow" else [
        {"name": "api-bridge", "description": "Deterministic API bridge 日本語"},
        {"name": "docs", "description": "Documentation only"},
    ]
    print(json.dumps(result, ensure_ascii=False))
else:
    event("unsupported")
    sys.exit(3)
event("returned")
