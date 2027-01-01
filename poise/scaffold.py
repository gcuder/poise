#!/usr/bin/env python3
"""
Copy the parts of a poise harness that need no judgment into a repository.

The generator (SKILL.md) has an agent decide the layer model, the rules and
the docs. Everything else is the same in every repository: the plan, OKF and
gc scripts, and the static docs of the knowledge bundle. This script copies
those from templates/core, fills in the repository name, and never overwrites
a file unless told to. It prints what it did and what is left for the agent.

Usage:
    python3 scaffold.py --repo <dir> --name <repo-name>                # new harness
    python3 scaffold.py --repo <dir> --name <repo-name> --agent-hooks  # + scripts other agents' hooks call
    python3 scaffold.py --repo <dir> --name <repo-name> --upgrade      # refresh the scripts of an existing one
    python3 scaffold.py --repo <dir> --name <repo-name> --dry-run      # only print

Standard library only. Exit 0 on success, 2 on bad arguments or a template
that still has an unfilled placeholder.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

TEMPLATES = Path(__file__).resolve().parent / "templates" / "core"

# Scripts every harness needs: git hooks and make targets call them.
MACHINERY = ["_okf.py", "_plans.py", "check_okf.py", "archive_plans.py",
             "migrate_okf.py", "gc_static.py", "require_plan.py"]
# Scripts only the hooks of Claude Code, Codex and OpenCode call. Pi has what
# they do built in.
AGENT_HOOKS = ["session_brief.py", "nudge_plan.py", "nudge_docs.py", "capture_plan.py"]
# Docs that are the same in every bundle (source below templates/core → target).
STATIC_DOCS = {
    "docs/index.md.tmpl": "docs/index.md",
    "docs/exec-plans/index.md": "docs/exec-plans/index.md",
    "docs/exec-plans/template.md": "docs/exec-plans/template.md",
    "docs/product-specs/index.md": "docs/product-specs/index.md",
    "docs/product-specs/template.md": "docs/product-specs/template.md",
    "docs/references/index.md": "docs/references/index.md",
}
# Directories git would not keep while empty.
EMPTY_DIRS = ["docs/exec-plans/active", "docs/exec-plans/completed", "docs/decisions"]
# Lines the harness needs in these files (see SKILL.md, Phase 3).
LINES = {
    ".gitignore": ["docs/.gc-report-*.md"],
    ".gitattributes": ["docs/exec-plans/log.md merge=union", "docs/exec-plans/index.md merge=union"],
}
# What the agent writes from the other templates, for the closing report.
AUTHORED = [
    "AGENTS.md", "Makefile (harness targets)", "lefthook.yml",
    "scripts/check_architecture.py", "scripts/check_style.py",
    "tests/test_architecture.py", "tests/test_style.py",
    "docs/architecture.md", "docs/conventions.md", "docs/workflows.md", "docs/quality.md",
    "docs/decisions/NNN-*.md", "docs/references/<package>.md", "the agent adapter(s)",
]

PLACEHOLDER = re.compile(r"\{\{[A-Z_]+\}\}")


def render(source: Path, name: str) -> str:
    text = source.read_text(encoding="utf-8").replace("{{REPO_NAME}}", name)
    left = PLACEHOLDER.search(text)
    if left:
        raise ValueError(f"{source} still has {left.group(0)}: it needs an agent, not this script")
    return text


class Scaffold:
    def __init__(self, repo: Path, name: str, dry_run: bool) -> None:
        self.repo = repo
        self.name = name
        self.dry_run = dry_run
        self.report: list[tuple[str, str]] = []

    def write(self, target: str, text: str, overwrite: bool) -> None:
        path = self.repo / target
        if path.exists():
            if path.read_text(encoding="utf-8", errors="ignore") == text:
                self.report.append(("current", target))
                return
            if not overwrite:
                self.report.append(("kept", target))
                return
            status = "updated"
        else:
            status = "created"
        if not self.dry_run:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        self.report.append((status, target))

    def scripts(self, names: list[str], overwrite: bool) -> None:
        for script in names:
            self.write(f"scripts/{script}", render(TEMPLATES / "scripts" / f"{script}.tmpl", self.name), overwrite)

    def docs(self) -> None:
        for source, target in STATIC_DOCS.items():
            self.write(target, render(TEMPLATES / source, self.name), overwrite=False)
        for directory in EMPTY_DIRS:
            path = self.repo / directory
            if path.exists() and any(path.iterdir()):
                continue
            self.write(f"{directory}/.gitkeep", "", overwrite=False)

    def lines(self) -> None:
        for target, wanted in LINES.items():
            path = self.repo / target
            current = path.read_text(encoding="utf-8", errors="ignore") if path.exists() else ""
            missing = [line for line in wanted if line not in current.splitlines()]
            if not missing:
                self.report.append(("current", target))
                continue
            text = current + ("" if not current or current.endswith("\n") else "\n") + "\n".join(missing) + "\n"
            if not self.dry_run:
                path.write_text(text, encoding="utf-8")
            self.report.append(("updated" if current else "created", target))


def main() -> int:
    parser = argparse.ArgumentParser(description="Copy the fixed parts of a poise harness into a repository.")
    parser.add_argument("--repo", required=True, type=Path, help="repository (or harness root) to write into")
    parser.add_argument("--name", required=True, help="repository name, for the scripts' headers and docs/index.md")
    parser.add_argument("--agent-hooks", action="store_true",
                        help="also copy the scripts the hooks of Claude Code, Codex and OpenCode call")
    parser.add_argument("--upgrade", action="store_true",
                        help="overwrite the copied scripts with this poise version's; docs are never overwritten")
    parser.add_argument("--dry-run", action="store_true", help="print what would happen, write nothing")
    args = parser.parse_args()

    repo = args.repo.resolve()
    if not repo.is_dir():
        print(f"scaffold: {repo} is not a directory", file=sys.stderr)
        return 2

    scaffold = Scaffold(repo, args.name, args.dry_run)
    try:
        scaffold.scripts(MACHINERY, overwrite=args.upgrade)
        # An upgrade refreshes the hook scripts a repository already has, asked for or not.
        hooks = [s for s in AGENT_HOOKS if args.agent_hooks or (args.upgrade and (repo / "scripts" / s).exists())]
        scaffold.scripts(hooks, overwrite=args.upgrade)
        scaffold.docs()
        scaffold.lines()
    except (OSError, ValueError) as error:
        print(f"scaffold: {error}", file=sys.stderr)
        return 2

    width = max(len(status) for status, _ in scaffold.report)
    for status, target in scaffold.report:
        print(f"{status:<{width}}  {target}")
    kept = [target for status, target in scaffold.report if status == "kept"]
    if kept:
        print(f"\n{len(kept)} file(s) kept as they are: they exist and differ. "
              "Pass --upgrade to refresh scripts; docs are yours to merge.")
    if args.dry_run:
        print("\nDry run: nothing was written.")
    print("\nLeft for the agent, from the other templates: " + ", ".join(AUTHORED) + ".")
    return 0


if __name__ == "__main__":
    sys.exit(main())
