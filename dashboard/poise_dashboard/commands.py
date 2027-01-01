"""`poise doctor` and `poise upgrade`: the generator, for a person in a terminal.

The generator and its templates are part of the poise skill. What runs is the
newest one installed for an agent here, so a harness is the same whether the
person or the agent brings it up to date.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

from . import __version__
from .projects import locate

ABOUT = {"doctor": "say what is missing or out of date in the harness of a repository",
         "upgrade": "bring the harness of a repository to the poise version your agents have"}
# The installer of the release this command came with, downloaded and then run.
INSTALL = f"curl -fsSLO https://raw.githubusercontent.com/gcuder/poise/{__version__}/install.sh\n  sh install.sh"
NEWEST = "https://github.com/gcuder/poise#quickstart"


def number(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in re.findall(r"\d+", version)[:3])


def skills(repo: Path) -> list[tuple[str, Path]]:
    """Every poise skill that an agent would find here, with its version, the one to use first."""
    home = Path.home()
    places = [home / ".claude/skills/poise", Path(os.environ.get("CODEX_HOME") or home / ".codex") / "skills/poise",
              Path(os.environ.get("PI_CODING_AGENT_DIR") or home / ".pi/agent") / "skills/poise", home / ".agents/skills/poise",
              repo / ".claude/skills/poise", repo / ".agents/skills/poise", *home.glob(".claude/plugins/cache/*/poise/*/poise")]
    clone = Path(__file__).resolve().parents[2] / "poise"  # run from a clone, it is the one next to this package
    found = []
    for place in [clone] if (clone / "SKILL.md").is_file() else places:
        try:
            said = re.search(r'^version:\s*"?([0-9][^"\s]*)', (place / "SKILL.md").read_text(encoding="utf-8"), re.MULTILINE)
        except OSError:
            continue
        if said and (place / "scripts/poise.py").is_file():
            found.append((said.group(1), place))
    return sorted(found, key=lambda item: number(item[0]), reverse=True)


def harness_version(repo: Path) -> str:
    found = re.search(r'"poise_version"\s*:\s*"([^"]*)"', (repo / "poise.json").read_text(encoding="utf-8", errors="replace"))
    return found.group(1) if found else ""


def run(command: str, argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog=f"poise {command}", description=f"{ABOUT[command][0].upper()}{ABOUT[command][1:]}.")
    parser.add_argument("repo", nargs="?", default=".", help="the repository (default: the one you are in)")
    if command == "upgrade":
        parser.add_argument("--dry-run", action="store_true", help="only show what would change")
        parser.add_argument("--yes", action="store_true", help="do not ask first")
    args = parser.parse_args(argv)

    def refuse(text: str) -> int:
        print(f"poise: {text}", file=sys.stderr)
        return 1

    start = Path(args.repo).expanduser().resolve()
    if not start.is_dir():
        return refuse(f"{start} is not a folder.")
    repo = locate(start)
    if repo is None or not (repo / "poise.json").is_file():
        if repo and (repo / "scripts/check_architecture.py").is_file():
            return refuse('this harness is from poise 1, and its rules have to be read by your agent. Say "upgrade harness" to it.')
        return refuse(f'no harness found in {start}. Say "generate harness for this repo" to your agent.')
    found = skills(repo)
    if not found:
        return refuse(f"the poise skill is not installed for any agent. Install it with:\n\n  {INSTALL}\n")
    version, skill = found[0]
    if number(harness_version(repo)) > number(version):
        return refuse(f"this harness is {harness_version(repo)}, and the newest poise installed here is {version}. Update poise first, with the install lines of the newest release:\n\n  {NEWEST}\n")

    def generator(*more: str, quiet: bool = False) -> subprocess.CompletedProcess[str]:
        return subprocess.run([sys.executable, str(skill / "scripts/poise.py"), command, "--repo", str(repo), *more],
                              env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONIOENCODING": "utf-8"},
                              stdout=subprocess.PIPE if quiet else None, text=True, encoding="utf-8", check=False)

    print(f"{repo}\npoise {version} from {skill}\n", flush=True)
    if command == "doctor":
        return generator().returncode

    preview = generator("--dry-run", quiet=True)
    if preview.returncode:
        print(preview.stdout, end="")
        return preview.returncode
    if harness_version(repo) == version and not re.search(r"^would (write|remove)", preview.stdout, re.MULTILINE):
        print("\n".join(line for line in preview.stdout.splitlines() if not line.startswith("Would upgrade")).strip())
        print("\nNothing to upgrade.")
        return 0
    print(preview.stdout, flush=True)
    if args.dry_run:
        return 0
    if not args.yes:
        if not sys.stdin.isatty():
            return refuse("nothing was changed. Run it in a terminal to confirm, or add --yes.")
        try:
            agreed = input("Make these changes? [y/N] ").strip().lower() in ("y", "yes")
        except (EOFError, KeyboardInterrupt):
            agreed = False
            print()
        if not agreed:
            print("Nothing was changed.")
            return 1
    done = generator(quiet=True)
    if done.returncode:
        print(done.stdout, end="")
        return done.returncode
    print(f"The harness is now {version}. Look at it with `git diff`, then commit it. Restart your agents to load it.\n"
          'AGENTS.md is yours and was not changed. Say "upgrade harness" to your agent if its rules need an update too.')
    return 0
