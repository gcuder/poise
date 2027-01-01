"""Open the dashboard for a repository that has a Poise harness.

    poise-dashboard [repo]            the repo defaults to the current directory
    poise-dashboard --no-browser      print the link only, e.g. over SSH
    poise-dashboard --port 4517       use a fixed port

It runs until you press Ctrl-C and answers only this machine.
"""

from __future__ import annotations

import argparse
import os
import signal
import sys
import webbrowser
from pathlib import Path

from . import harness
from .server import Dashboard


def find_repo(start: Path) -> Path | None:
    """The nearest directory, going up, that holds a Poise harness."""
    return next((path for path in (start, *start.parents) if harness.present(path)), None)


def main() -> int:
    parser = argparse.ArgumentParser(prog="poise-dashboard", description="See a Poise repository in your browser.")
    parser.add_argument("repo", nargs="?", default=".", help="the repository (default: the current directory)")
    parser.add_argument("--port", type=int, default=0, help="a fixed port (default: any free one)")
    parser.add_argument("--no-browser", action="store_true", help="print the link and do not open it")
    args = parser.parse_args()

    start = Path(args.repo).expanduser().resolve()
    repo = find_repo(start)
    if repo is None:
        print(f"poise-dashboard: no Poise harness found in {start}.\n"
              'Open the repository in your agent and say "generate harness for this repo", then try again.', file=sys.stderr)
        return 1
    try:
        markers = harness.call(repo, "markers")["markers"]
    except harness.Failed as error:
        print(f"poise-dashboard: {error}", file=sys.stderr)
        return 1
    # An agent may open the dashboard for a person, but it then holds the link.
    # Approving a plan and changing the rules stay with the person.
    agent = any(os.environ.get(name) for name in markers)
    try:
        dashboard = Dashboard(repo, args.port, view_only=agent)
    except OSError as error:
        print(f"poise-dashboard: port {args.port} cannot be used: {error}", file=sys.stderr)
        return 1

    opened = not args.no_browser and not os.environ.get("SSH_CONNECTION") and _open(dashboard.url)
    print(f"Dashboard for {repo.name}{' (view only, because an agent started it)' if agent else ''}:\n\n  {dashboard.url}\n")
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
        dashboard.leave()
    return 0


def _open(url: str) -> bool:
    try:
        return webbrowser.open(url)
    except (webbrowser.Error, OSError):
        return False


if __name__ == "__main__":
    sys.exit(main())
