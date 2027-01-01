"""Open the dashboard for your repositories and their worktrees.

    poise                   the repo you are in, or else all your projects
    poise path/to/repo      this one. It is remembered as a project
    poise --no-browser      print the link only, e.g. over SSH
    poise --port 4517       use a fixed port

It runs until you press Ctrl-C and answers only this machine. `poise doctor` and
`poise upgrade` look after a harness instead: see commands.py.
"""

from __future__ import annotations

import argparse
import os
import signal
import sys
import webbrowser
from pathlib import Path

from . import __version__, commands, harness
from .projects import locate
from .server import Dashboard

# What a command started by an agent has in its environment, as in the harness's require_plan.py.
AGENT_MARKERS = ("POISE_AGENT", "CLAUDECODE", "CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED", "CODEX_THREAD_ID")


def main() -> int:
    if sys.argv[1:] and sys.argv[1] in commands.ABOUT:
        return commands.run(sys.argv[1], sys.argv[2:])
    parser = argparse.ArgumentParser(prog="poise", description="See your Poise repositories in your browser.",
                                     formatter_class=argparse.RawDescriptionHelpFormatter,
                                     epilog="other commands:\n" + "\n".join(f"  poise {name:<14} {about}" for name, about in commands.ABOUT.items()))
    parser.add_argument("repo", nargs="?", default="", help="the repository (default: the one you are in, or else all your projects)")
    parser.add_argument("--port", type=int, default=0, help="a fixed port (default: any free one)")
    parser.add_argument("--no-browser", action="store_true", help="print the link and do not open it")
    parser.add_argument("--version", action="version", version=f"poise {__version__}")
    args = parser.parse_args()

    start = Path(args.repo or ".").expanduser().resolve()
    repo = locate(start) if start.is_dir() else None
    # An agent may open the dashboard for a person, but it then holds the link.
    # Approving a plan and changing the rules stay with the person, and so do the other projects.
    agent = any(os.environ.get(name) for name in AGENT_MARKERS)
    if args.repo and repo is None:
        print(f"poise: {start} is {'not a git repository' if start.is_dir() else 'not a folder'}.", file=sys.stderr)
        return 1
    if not (repo and harness.present(repo)) and agent:
        print(f"poise: no Poise harness found in {start}.\n"
              'Open the repository in your agent and say "generate harness for this repo", then try again.', file=sys.stderr)
        return 1
    if not args.repo and not (repo and harness.present(repo)):
        repo = None  # run anywhere else, it shows the projects and adds none
    try:
        dashboard = Dashboard(repo, args.port, view_only=agent)
    except OSError as error:
        print(f"poise: port {args.port} cannot be used: {error}", file=sys.stderr)
        return 1

    opened = not args.no_browser and not os.environ.get("SSH_CONNECTION") and _open(dashboard.url)
    print(f"Dashboard for {repo.name if repo else 'your projects'}{' (view only, because an agent started it)' if agent else ''}:\n\n  {dashboard.url}\n")
    if os.environ.get("SSH_CONNECTION"):
        print(f"From your own machine, forward the port first: ssh -L {dashboard.port}:127.0.0.1:{dashboard.port} <this host>\n")
    print("It is open." if opened else "Open the link in your browser.", "Press Ctrl-C to stop.", flush=True)
    for name in ("SIGTERM", "SIGHUP"):  # a closed terminal ends it like Ctrl-C does
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), signal.default_int_handler)
    try:
        dashboard.serve()
    except KeyboardInterrupt:
        print()
    finally:
        dashboard.projects.leave()
    return 0


def _open(url: str) -> bool:
    try:
        return webbrowser.open(url)
    except (webbrowser.Error, OSError):
        return False


if __name__ == "__main__":
    sys.exit(main())
