"""Asks a repository's own harness scripts, each time in a fresh process.

The scripts read poise.json when they are imported. A new process per question
means an answer is never older than the rules on disk, and a harness that is
upgraded while the dashboard runs is picked up by the next question.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

WORKER = Path(__file__).resolve().parent / "worker.py"
TIMEOUT = 120


class Failed(Exception):
    """The harness could not answer. `status` is the HTTP status that fits."""

    def __init__(self, message: str, status: int = 500) -> None:
        super().__init__(message)
        self.status = status


def present(repo: Path) -> bool:
    return (repo / "poise.json").is_file() and (repo / "scripts" / "_plans.py").is_file()


def call(repo: Path, command: str, **given: object) -> dict:
    env = {**os.environ, "CLAUDE_PROJECT_DIR": str(repo), "PYTHONDONTWRITEBYTECODE": "1", "PYTHONIOENCODING": "utf-8"}
    try:
        done = subprocess.run([sys.executable, str(WORKER), str(repo), command], input=json.dumps(given), cwd=repo, env=env,
                              capture_output=True, text=True, encoding="utf-8", timeout=TIMEOUT)
    except subprocess.TimeoutExpired:
        raise Failed(f"The harness did not answer within {TIMEOUT} seconds.") from None
    try:
        answer = json.loads(done.stdout)
    except ValueError:
        last = (done.stderr.strip().splitlines() or ["no output"])[-1]
        raise Failed(f"The harness scripts in {repo.name}/scripts failed: {last}") from None
    if "error" in answer:
        raise Failed(answer["error"], answer.get("status", 500))
    return answer
