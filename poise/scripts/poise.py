#!/usr/bin/env python3
"""
poise — generate, upgrade and check an agent harness.

The mechanical part of the poise skill. An agent decides what only it can
(the layer order, the package rules, the prose in docs/) and writes those
decisions into one file, poise.json. This script does everything else, the
same way every time:

    poise.py detect  --repo DIR    print a starter poise.json for the repo
                     [--write]     ... and save it if there is none yet
    poise.py init    --repo DIR    render the harness from poise.json
    poise.py upgrade --repo DIR    refresh the managed files to this version
                     [--dry-run]   ... or only say what would change
    poise.py doctor  --repo DIR    say what is missing, stale or unfilled

Managed files (scripts/, poise.mk, the agent adapters) are pure functions of
poise.json and the templates, so `upgrade` rewrites them. A managed file that
was edited by hand is left alone and reported; pass --force to replace it.
Authored files (AGENTS.md, docs/, Makefile, lefthook.yml, WORKFLOW.md) are
written once and never overwritten.

Standard library only. Python 3.10+.
"""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
import types
from datetime import datetime, timedelta, timezone
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
TEMPLATES = SKILL / "templates"
# slop-guard's rules ship as templates. Its runner is used from there to check a
# `slop_guard` setting and to count findings before a harness exists.
SLOP_PYTHON, SLOP_OXLINT = TEMPLATES / "slop_guard/python", TEMPLATES / "slop_guard/oxlint"
sys.dont_write_bytecode = True  # no __pycache__ among the templates
sys.path.insert(0, str(SLOP_PYTHON))
from slop_guard import runner as slop  # noqa: E402
AGENTS = ("claude-code", "codex", "opencode", "pi")
AGENT_DIRS = {"claude-code": ".claude", "codex": ".codex", "opencode": ".opencode", "pi": ".pi"}
MANIFEST = "scripts/.poise-manifest.json"
PLACEHOLDER = re.compile(r"\{\{([A-Z_]+)\}\}")
# Files earlier poise versions generated and this one no longer ships.
OBSOLETE = ("scripts/migrate_okf.py", ".pi/hooks/archive_plans.py")
CODEX_BEGIN, CODEX_END = "# >>> poise hooks >>>", "# <<< poise hooks <<<"
CODEX_OWNED = re.compile(r"\.codex/hooks/(session_start|user_prompt_submit|stop_nudge|pre_bash|pre_edit|post_edit)\.sh")
CLAUDE_OWNED = re.compile(r"\.claude/hooks/[a-z_]+\.sh")
# Generated only while `plan_gate.review` is on, and removed when it is switched off.
REVIEW_FILES = ("scripts/_review.py", "scripts/plan_review.py", "scripts/plan_review.html", "scripts/plan_fonts.css",
                "scripts/plan_visual.md",
                ".claude/hooks/plan_review.sh")
REVIEW_TOOL = "review_plan"
# Agents may start in a subdirectory, so the server is found through Git.
REVIEW_SERVER = 'exec python3 "$(git rev-parse --show-toplevel)/scripts/plan_review.py"'
REVIEW_TIMEOUT = 1800  # seconds; plan_review.py answers before this


def version() -> str:
    found = re.search(r'^version:\s*"?([0-9][^"\s]*)"?', (SKILL / "SKILL.md").read_text(), re.MULTILINE)
    return found.group(1) if found else "0.0.0"


# ── Language defaults ────────────────────────────────────────────────────────

LANGUAGES: dict[str, dict] = {
    "python": {
        "extensions": [".py"],
        "banned_logging": [{"pattern": r"\bprint\s*\(", "label": "print()"}],
        "logger_hint": "Use logging.getLogger(__name__) with structured fields.",
        "commands": {"test": "python3 -m pytest -q", "lint": "ruff check .", "format": "ruff format ."},
        "checks": [("ruff", ["format", "{file}"]), ("ruff", ["check", "{file}"])],
    },
    "typescript": {
        "extensions": [".ts", ".tsx"],
        "banned_logging": [{"pattern": r"\bconsole\.(log|debug|info)\s*\(", "label": "console.*()"}],
        "logger_hint": "Use the project logger with structured fields.",
        "commands": {"test": "npm test", "lint": "npx eslint .", "format": "npx prettier --write .",
                     "typecheck": "npx tsc --noEmit"},
        "checks": [("npx", ["prettier", "--write", "{file}"]), ("npx", ["eslint", "{file}"])],
    },
    "javascript": {
        "extensions": [".js", ".jsx", ".mjs"],
        "banned_logging": [{"pattern": r"\bconsole\.(log|debug|info)\s*\(", "label": "console.*()"}],
        "logger_hint": "Use the project logger with structured fields.",
        "commands": {"test": "npm test", "lint": "npx eslint .", "format": "npx prettier --write ."},
        "checks": [("npx", ["prettier", "--write", "{file}"]), ("npx", ["eslint", "{file}"])],
    },
    "go": {
        "extensions": [".go"],
        "banned_logging": [{"pattern": r"\bfmt\.Print(ln|f)?\s*\(", "label": "fmt.Print*()"}],
        "logger_hint": "Use log/slog with structured fields.",
        "commands": {"test": "go test ./...", "lint": "go vet ./...", "format": "gofmt -w ."},
        "checks": [("gofmt", ["-w", "{file}"])],
    },
    "rust": {
        "extensions": [".rs"],
        "banned_logging": [{"pattern": r"\bprintln!\s*\(", "label": "println!()"}],
        "logger_hint": "Use the tracing macros with structured fields.",
        "commands": {"test": "cargo test", "lint": "cargo clippy", "format": "cargo fmt"},
        "checks": [("rustfmt", ["{file}"])],
    },
}
SKIP = {".git", "node_modules", ".venv", "venv", "dist", "build", "target", "docs", "scripts", "tests", "test"}


def detect_language(repo: Path) -> str:
    has = lambda *names: any((repo / name).exists() for name in names)  # noqa: E731
    if has("pyproject.toml", "setup.py", "requirements.txt"):
        return "python"
    if has("package.json"):
        return "typescript" if has("tsconfig.json") else "javascript"
    if has("go.mod"):
        return "go"
    if has("Cargo.toml"):
        return "rust"
    return ""


def _tool_known(repo: Path, command: str, args: list[str]) -> bool:
    """A check is proposed only if its tool is installed or named by the project."""
    tool = args[0] if command == "npx" else command
    if command != "npx" and shutil.which(tool):
        return True
    for name in ("package.json", "pyproject.toml", "requirements.txt", "requirements-dev.txt", "Makefile"):
        try:
            if tool in (repo / name).read_text(errors="ignore"):
                return True
        except OSError:
            pass
    return False


def _command_known(repo: Path, line: str) -> bool:
    command, *args = line.split()
    if command == "npx" and args[0] == "tsc":
        return (repo / "tsconfig.json").exists()
    return _tool_known(repo, command, args)


def detect(repo: Path) -> dict:
    language = detect_language(repo)
    lang = LANGUAGES.get(language, {})
    checks = [{"extensions": lang["extensions"], "command": command, "args": args}
              for command, args in lang.get("checks", []) if _tool_known(repo, command, args)]
    agents = [agent for agent in AGENTS if (repo / AGENT_DIRS[agent]).is_dir()]
    commands = {"run": "", "test": "", "lint": "", "typecheck": "", "format": "", "deploy": ""}
    for name, line in lang.get("commands", {}).items():
        # The test runner is the language's own; other tools are proposed only if the repo has them.
        if name == "test" or _command_known(repo, line):
            commands[name] = line
    return {
        "poise_version": version(),
        "repo_name": repo.name,
        "description": "",
        "language": language,
        "agents": agents,
        "layers": [],
        "cross_cutting": [],
        "restricted_packages": [],
        "forbidden_packages": [],
        "style": {
            "max_file_lines": 400,
            "source_extensions": lang.get("extensions", []),
            "banned_logging": lang.get("banned_logging", []),
            "logger_hint": lang.get("logger_hint", "Use the project logger."),
            "naming_rules": [],
            "component_rules": [],
        },
        "commands": commands,
        "checks": checks,
        "slop_guard": {"python": {"groups": [], "ignore": [], "options": {}},
                       "typescript": {"groups": [], "ignore": [], "options": {}}, "tests": False},
        "guard": {"dangerous": [], "secrets": []},
        "plan_gate": {"threshold": 2, "stale_days": 30, "commit": "agent", "review": False},
        "docs": {"frontmatter": True},
    }


def source_dirs(repo: Path) -> list[str]:
    """Directories that hold source files: candidates for layers, for the agent to order."""
    found: set[str] = set()
    for base in (repo, repo / "src", *[d for d in repo.iterdir() if d.is_dir() and d.name not in SKIP]):
        try:
            children = [c for c in base.iterdir() if c.is_dir() and not c.name.startswith(".") and c.name not in SKIP]
        except OSError:
            continue
        for child in children:
            if any(f.suffix in {".py", ".ts", ".tsx", ".js", ".go", ".rs"} for f in child.glob("*") if f.is_file()):
                found.add(str(child.relative_to(repo)))
    return sorted(found)


# ── Adopting a harness generated before poise.json existed ───────────────────

def _literals(path: Path, names: set[str]) -> dict:
    """Top-level constants of a legacy linter, read without running it."""
    try:
        tree = ast.parse(path.read_text(errors="ignore"))
    except (OSError, SyntaxError):
        return {}
    found: dict = {}
    for node in tree.body:
        target = node.target if isinstance(node, ast.AnnAssign) else (
            node.targets[0] if isinstance(node, ast.Assign) and len(node.targets) == 1 else None)
        if isinstance(target, ast.Name) and target.id in names and node.value is not None and target.id not in found:
            try:
                found[target.id] = ast.literal_eval(node.value)
            except (ValueError, SyntaxError):
                pass
    return found


def adopt(repo: Path) -> dict:
    """A poise.json built from the rules a pre-1.3 harness kept inside its linters."""
    config = detect(repo)
    arch = _literals(repo / "scripts/check_architecture.py",
                     {"LAYERS", "CROSS_CUTTING", "RESTRICTED_PACKAGES", "FORBIDDEN_PACKAGES"})
    style = _literals(repo / "scripts/check_style.py",
                      {"MAX_FILE_LINES", "SOURCE_EXTENSIONS", "BANNED_LOGGING_CALLS", "LOGGER_HINT",
                       "NAMING_RULES", "COMPONENT_RULES"})
    config["layers"] = list(arch.get("LAYERS") or [])
    config["cross_cutting"] = sorted(arch.get("CROSS_CUTTING") or [])
    config["restricted_packages"] = [
        {"package": package, "allowed_layers": sorted(rule.get("allowed_layers") or []),
         "remediation": str(rule.get("remediation") or "")}
        for package, rule in (arch.get("RESTRICTED_PACKAGES") or {}).items() if isinstance(rule, dict)]
    config["forbidden_packages"] = [{"package": package, "remediation": str(text)}
                                    for package, text in (arch.get("FORBIDDEN_PACKAGES") or {}).items()]
    kept = config["style"]
    if "MAX_FILE_LINES" in style:
        kept["max_file_lines"] = style["MAX_FILE_LINES"]
    if style.get("SOURCE_EXTENSIONS"):
        kept["source_extensions"] = sorted(style["SOURCE_EXTENSIONS"])
    if "BANNED_LOGGING_CALLS" in style:
        kept["banned_logging"] = [{"pattern": pattern, "label": label} for pattern, label in style["BANNED_LOGGING_CALLS"]]
    for key, name in (("logger_hint", "LOGGER_HINT"), ("naming_rules", "NAMING_RULES"), ("component_rules", "COMPONENT_RULES")):
        if name in style:
            kept[key] = style[name]
    return config


# ── Plan review in the browser (plan_gate.review) ────────────────────────────

REVIEW_TARGET = """
# Open a plan's review in your browser: make review [name=<slug>]. For you, not
# for the agent: it opens the page itself when it submits a plan.
.PHONY: review
review:
	@python3 scripts/plan_review.py --open $(name)
"""


# How a plan gets approved, as the plan commands and entry files put it: (review off, review on).
_REVIEW = ("Call the `review_plan` tool with the plan's path. It opens the plan in the\n"
           "{pad}user's browser and waits for their decision. Answer every comment in the plan\n"
           "{pad}and call it again until it returns `approved`; only then edit source files.\n"
           "{pad}Never write `review` or `verified` into the plan yourself.")
APPROVAL = {
    "APPROVAL_CLAUDE": (
        "Ask the user to confirm before starting implementation. Once they confirm,\n"
        '   add `verified: [{by: "human:<their git user.email>", at: <UTC timestamp>}]`\n'
        "   to the frontmatter.", _REVIEW.format(pad="   ")),
    "APPROVAL_OPENCODE": ("Ask the user to confirm before implementing.", _REVIEW.format(pad="   ")),
    "APPROVAL_PI": ("Summarise the approach and wait for explicit user approval before implementing.", _REVIEW.format(pad="")),
    "APPROVAL_WORKFLOW": ("", "\n- " + _REVIEW.format(pad="  ") + "\n  In plan mode, leave it first: the tool needs to write the plan."),
    "APPROVAL_AGENTS": ("", "\nA plan also needs the user's approval in the browser: submit it with the\n"
                            "`review_plan` tool and edit source files only once it returns `approved`."),
}


def reviewing(config: dict) -> bool:
    return config["plan_gate"].get("review") is True


def with_review(kind: str, text: str) -> str:
    """Our part of an agent's settings, extended with the review tool."""
    if kind == "claude":
        settings = json.loads(text)
        gates = settings["hooks"]["PreToolUse"]
        for group in gates:
            if any("pre_write_plan_gate.sh" in hook["command"] for hook in group["hooks"]):
                group["matcher"] += f"|mcp__poise__{REVIEW_TOOL}"
        gates.append({"matcher": "ExitPlanMode", "hooks": [{
            "type": "command", "command": 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/plan_review.sh"',
            "timeout": REVIEW_TIMEOUT}]})
        return json.dumps(settings, indent=2) + "\n"
    if kind == "codex":
        server = (
            "\n# Plan review: the `review_plan` tool opens a page in your browser and waits.\n"
            f"[mcp_servers.poise]\ncommand = \"sh\"\nargs = [\"-c\", '{REVIEW_SERVER}']\n"
            # Codex passes servers a short list of variables; these find your browser.
            'env_vars = ["BROWSER", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "SSH_CONNECTION", "WSL_DISTRO_NAME"]\n'
            f"tool_timeout_sec = {REVIEW_TIMEOUT}\n")
        text = text.replace('matcher = "^(apply_patch|Edit|Write)$"',
                            f'matcher = "^(apply_patch|Edit|Write|mcp__poise__{REVIEW_TOOL})$"', 1)
        return text.replace(CODEX_END, server + CODEX_END)
    if kind == "opencode":
        config = json.loads(text)
        config["mcp"] = {"poise": {"type": "local", "command": ["sh", "-c", REVIEW_SERVER]}}
        return json.dumps(config, indent=2) + "\n"
    return text


def merge_mcp_json(current: str, on: bool) -> str:
    """Claude Code's .mcp.json with our server added or taken out. Empty: no file needed."""
    try:
        config = json.loads(current) if current.strip() else {}
        servers = dict(config.get("mcpServers") or {})
    except (ValueError, AttributeError, TypeError):
        raise SystemExit("poise: .mcp.json is not valid JSON; fix it and rerun.")
    servers.pop("poise", None)
    if on:
        servers["poise"] = {"command": "python3", "args": ["${CLAUDE_PROJECT_DIR:-.}/scripts/plan_review.py"]}
    if not servers and set(config) <= {"mcpServers"}:
        return ""
    return json.dumps({**config, "mcpServers": servers}, indent=2) + "\n"


# ── Values for the templates ─────────────────────────────────────────────────

def rule_bullets(config: dict) -> list[str]:
    bullets = []
    for rule in config["restricted_packages"]:
        where = ", ".join(f"`{layer}/`" for layer in rule["allowed_layers"])
        bullets.append(f"- No `{rule['package']}` imports outside {where}. {rule['remediation']}".rstrip())
    for rule in config["forbidden_packages"]:
        bullets.append(f"- No `{rule['package']}` anywhere in this repo. {rule['remediation']}".rstrip())
    return bullets


def values(config: dict) -> dict[str, str]:
    """Every placeholder this script can fill. The rest are left for the agent."""
    layers, style, commands = config["layers"], config["style"], config["commands"]
    arrows = " → ".join(layers) if layers else "(no layers defined yet — set `layers` in poise.json)"
    cross = ", ".join(config["cross_cutting"]) or "none"
    bullets = rule_bullets(config)
    now = datetime.now(timezone.utc)
    unset = lambda name: f'@echo "No {name} command configured: set commands.{name} in poise.json"'  # noqa: E731

    style_rules = [f"- Files stay under {style['max_file_lines']} lines — split along clear seams"]
    if style["banned_logging"]:
        labels = ", ".join(f"`{rule['label']}`" for rule in style["banned_logging"])
        style_rules.append(f"- No bare {labels}. {style['logger_hint']}")
    style_rules += [f"- {rule['hint']}" for rule in [*style["naming_rules"], *style["component_rules"]] if rule.get("hint")]
    slop_on = slop.Settings.read(config.get("slop_guard")).summary()
    if slop_on:
        style_rules.append(f"- slop-guard ({slop_on}) checks every edit for low-evidence code: no `Any` "
                           "inputs, unchecked casts or swallowed exceptions. See docs/conventions.md#slop-guard")

    shown = [(name, commands.get(name)) for name in ("run", "test", "lint", "typecheck", "format", "deploy")]
    existing = "\n".join(f"{command:<22}# {name}" for name, command in shown if command) or "# (no project commands configured)"

    extensions = [ext.lstrip(".") for ext in style["source_extensions"]] or ["*"]
    glob = f"*.{extensions[0]}" if len(extensions) == 1 else "*.{" + ",".join(extensions) + "}"
    pre_push = ""
    for name, label, fail in (("typecheck", "typecheck", "Type errors found."), ("test", "tests", "Tests failed.")):
        if commands.get(name):
            pre_push += f"    {label}:\n      run: {commands[name]}\n      fail_text: \"{fail}\"\n\n"
    python = config["language"] == "python"

    filled = {
        "REPO_NAME": config["repo_name"],
        "POISE_VERSION": version(),
        "GENERATED_AT": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "QUALITY_STALE_AFTER": (now + timedelta(days=90)).strftime("%Y-%m-%d"),
        "LAYER_MODEL_ARROW_DIAGRAM": arrows,
        "LAYER_MODEL_INLINE": arrows,
        "ASCII_LAYER_DIAGRAM": f"{arrows}\n\nEach layer imports only from layers to its left.\nCross-cutting (any layer may import): {cross}",
        "CROSS_CUTTING_LIST": cross,
        "NON_NEGOTIABLE_RULES": "\n".join(["- Respect the layer model: a layer never imports from a layer to its right", *bullets]),
        "MECHANICAL_BOUNDARIES_LIST": "\n".join(["- The layer order above", *bullets]),
        "RESTRICTED_PACKAGES_WORKFLOW_LIST": "\n".join(bullets) or "- (no package rules defined)",
        "STYLE_INVARIANTS_RULES": "\n".join(style_rules),
        "MAX_FILE_LINES": str(style["max_file_lines"]),
        "EXISTING_COMMANDS": existing,
        "SOURCE_GLOB": glob,
        "PRE_PUSH_PROJECT_COMMANDS": pre_push,
        "STRUCTURAL_TEST_LINE": "\n\tpython3 -m pytest tests/test_architecture.py -q" if python else "",
        "STRUCTURAL_STYLE_TEST_LINE": "\n\tpython3 -m pytest tests/test_style.py -q" if python else "",
        "REVIEW_TARGET": REVIEW_TARGET if reviewing(config) else "",
        **{name: texts[reviewing(config)] for name, texts in APPROVAL.items()},
        "FORMAT_TOOL": commands.get("format") or "none configured",
        "LINT_TOOL": commands.get("lint") or "none configured",
        "TYPECHECK_TOOL": commands.get("typecheck") or "none configured",
    }
    for name in ("run", "test", "lint", "format", "deploy"):
        filled[f"{name.upper()}_CMD"] = commands.get(name) or unset(name)
    if commands.get("typecheck"):
        filled["LINT_CMD"] += "\n\t" + commands["typecheck"]
    if config.get("description"):
        filled["REPO_ONE_LINE_DESCRIPTION"] = config["description"]
    if commands.get("test"):
        filled["TEST_COMMANDS_WITH_VARIANTS"] = commands["test"]
    if commands.get("deploy"):
        filled["DEPLOY_COMMANDS"] = commands["deploy"]
    return filled


def render(template: Path, filled: dict[str, str]) -> str:
    return PLACEHOLDER.sub(lambda m: filled.get(m.group(1), m.group(0)), template.read_text())


# ── The file plan ────────────────────────────────────────────────────────────

def _under(base: Path) -> list[Path]:
    return sorted(p for p in base.rglob("*") if p.is_file() and p.name not in ("ADAPTER.md", ".DS_Store"))


def _dest(relative: Path) -> str:
    text = relative.as_posix()
    return text[:-5] if text.endswith(".tmpl") else text


SLOP_DEST = "scripts/slop_guard/"


def slop_files(config: dict) -> list[tuple[str, Path]]:
    """slop-guard's rules, written only while a language in `slop_guard` names a group.

    The Python package always comes along: it holds the runner. The Oxlint plugin
    comes where `slop_guard.typescript` names a group, or the project has
    TypeScript or JavaScript source, so that `check_slop.py --count` can say
    what its groups would report.
    """
    settings = slop.Settings.read(config.get("slop_guard"))
    if not settings.on:
        return []
    keep = lambda path: "__pycache__" not in path.parts and path.suffix != ".pyc"  # noqa: E731
    items = [(SLOP_DEST + path.relative_to(SLOP_PYTHON / "slop_guard").as_posix(), path)
             for path in _under(SLOP_PYTHON / "slop_guard") if keep(path)]
    if settings.typescript.groups or slop.OXLINT_EXTENSIONS & set(config["style"]["source_extensions"]):
        items += [(SLOP_DEST + "oxlint/" + path.relative_to(SLOP_OXLINT).as_posix(), path) for path in _under(SLOP_OXLINT)]
    return items


def plan(config: dict) -> list[tuple[str, Path, str]]:
    """(destination, template, kind). kind: managed | once | claude | codex | opencode."""
    core = TEMPLATES / "core"
    python = config["language"] == "python"
    items: list[tuple[str, Path, str]] = []
    for template in _under(core):
        dest = _dest(template.relative_to(core))
        if dest.startswith("tests/") and not python:
            continue  # the structural tests are pytest files
        if dest == "docs/decisions/ADR-template.md":
            continue  # a pattern the agent copies per decision, not a doc
        if dest in REVIEW_FILES and not reviewing(config):
            continue
        managed = dest.startswith(("scripts/", "tests/")) or dest == "poise.mk"
        items.append((dest, template, "managed" if managed else "once"))
    for dest, template in slop_files(config):
        items.append((dest, template, "managed"))
    special = {".claude/settings.json": "claude", ".codex/config.toml": "codex",
               ".opencode/opencode.json": "opencode", "WORKFLOW.md": "once"}
    for agent in config["agents"]:
        base = TEMPLATES / "agents" / agent
        for template in _under(base):
            dest = _dest(template.relative_to(base))
            if dest in REVIEW_FILES and not reviewing(config):
                continue
            items.append((dest, template, special.get(dest, "managed")))
    return items


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def _strip_frontmatter(text: str) -> str:
    return re.sub(r"\A---\n.*?\n---\n+", "", text, count=1, flags=re.DOTALL)


def merge_claude(current: str, ours: str) -> str:
    """Our hooks replace earlier poise hooks; every other setting and hook stays."""
    try:
        settings = json.loads(current) if current.strip() else {}
    except ValueError:
        raise SystemExit("poise: .claude/settings.json is not valid JSON; fix it and rerun.")
    hooks = settings.setdefault("hooks", {})
    for event, groups in json.loads(ours)["hooks"].items():
        kept = [group for group in hooks.get(event, [])
                if not any(CLAUDE_OWNED.search(str(hook.get("command", ""))) for hook in group.get("hooks", []))]
        hooks[event] = kept + groups
    return json.dumps(settings, indent=2) + "\n"


def merge_codex(current: str, ours: str) -> str:
    """Replace the marked block and any earlier poise hook tables; keep the rest."""
    block = ours[ours.index(CODEX_BEGIN):ours.index(CODEX_END) + len(CODEX_END)]
    if not current.strip():
        return ours
    if CODEX_BEGIN in current and CODEX_END in current:
        current = current[:current.index(CODEX_BEGIN)] + current[current.index(CODEX_END) + len(CODEX_END):]
    # A group runs from a `[[hooks.Event]]` header to the next header that is not its own handler table.
    groups: list[list[str]] = [[]]
    for line in current.splitlines():
        header = line.strip().startswith("[")
        handler = re.match(r"\s*\[\[hooks\.\w+\.hooks\]\]", line)
        if header and not handler:
            groups.append([])
        groups[-1].append(line)
    kept = [group for group in groups
            if not (group and group[0].strip().startswith("[[hooks.") and CODEX_OWNED.search("\n".join(group)))]
    body = "\n".join(line for group in kept for line in group).rstrip()
    return (body + "\n\n" if body else "") + block + "\n"


def merge_opencode(current: str, ours: str) -> str:
    try:
        config = json.loads(current) if current.strip() else {}
    except ValueError:
        raise SystemExit("poise: .opencode/opencode.json is not valid JSON; fix it and rerun.")
    if "plan_review.py" in json.dumps((config.get("mcp") or {}).get("poise")):  # ours: put back below while review is on
        del config["mcp"]["poise"]
        if not config["mcp"]:
            del config["mcp"]
    for key, value in json.loads(ours).items():
        if key == "instructions":
            config[key] = list(dict.fromkeys([*config.get(key, []), *value]))
        elif key == "mcp":
            config[key] = {**config.get(key, {}), **value}
        else:
            config.setdefault(key, value)
    return json.dumps(config, indent=2) + "\n"


MERGES = {"claude": merge_claude, "codex": merge_codex, "opencode": merge_opencode}


def _append_lines(path: Path, lines: list[str], dry: bool) -> bool:
    current = path.read_text() if path.exists() else ""
    missing = [line for line in lines if line not in current.splitlines()]
    if missing and not dry:
        path.write_text(current + ("" if not current or current.endswith("\n") else "\n") + "\n".join(missing) + "\n")
    return bool(missing)


def apply(repo: Path, config: dict, force: bool = False, dry: bool = False) -> dict[str, list[str]]:
    """Write the harness. Returns what happened to each file, by outcome."""
    filled = values(config)
    manifest_path = repo / MANIFEST
    try:
        recorded: dict[str, str] = json.loads(manifest_path.read_text())["files"]
    except (OSError, ValueError, KeyError):
        recorded = {}
    out: dict[str, list[str]] = {"written": [], "unchanged": [], "kept": [], "skipped": [], "removed": [], "notes": []}
    files: dict[str, str] = {}

    def write(dest: str, text: str) -> None:
        if not dry:
            (repo / dest).parent.mkdir(parents=True, exist_ok=True)
            (repo / dest).write_text(text)
        out["written"].append(dest)

    for dest, template, kind in plan(config):
        target = repo / dest
        text = render(template, filled) if template.suffix == ".tmpl" else template.read_text()
        if dest.startswith("docs/") and not config["docs"]["frontmatter"] and dest != "docs/index.md":
            text = _strip_frontmatter(text)
        current = target.read_text(errors="ignore") if target.is_file() else None
        if kind in MERGES:
            text = MERGES[kind](current or "", with_review(kind, text) if reviewing(config) else text)
            out["unchanged"].append(dest) if text == current else write(dest, text)
        elif kind == "once":
            out["kept"].append(dest) if current is not None else write(dest, text)
        else:  # managed
            files[dest] = _sha(text)
            if current == text:
                out["unchanged"].append(dest)
            elif current is not None and not force and dest in recorded and _sha(current) != recorded[dest]:
                files[dest] = recorded[dest]
                out["skipped"].append(dest)
            else:
                write(dest, text)

    # Authored files this script owns a line or two of.
    makefile = repo / "Makefile"
    if makefile.is_file() and "poise.mk" not in makefile.read_text(errors="ignore"):
        if re.search(r"^check-arch:", makefile.read_text(errors="ignore"), re.MULTILINE):
            out["notes"].append("Makefile defines its own harness targets (from an older poise). They still work; "
                                "to use the managed ones, delete them and add `include poise.mk`.")
        else:
            _append_lines(makefile, ["", "# Harness targets (check, gc, plan, check-docs, docs-index). Managed by poise.",
                                     "include poise.mk"], dry)
            out["written"].append("Makefile (added `include poise.mk`)")
    if "claude-code" in config["agents"] and not (repo / "CLAUDE.md").exists():
        write("CLAUDE.md", "# See AGENTS.md\n")
    if "claude-code" in config["agents"]:
        servers = repo / ".mcp.json"
        current = servers.read_text() if servers.is_file() else ""
        if reviewing(config) or "plan_review.py" in current:  # otherwise none of our business
            text = merge_mcp_json(current, reviewing(config))
            if not text:
                if not dry:
                    servers.unlink()
                out["removed"].append(".mcp.json")
            elif not current or json.loads(text) != json.loads(current):
                write(".mcp.json", text)
    for keep in ("docs/exec-plans/active/.gitkeep", "docs/exec-plans/completed/.gitkeep", "docs/decisions/.gitkeep"):
        if not (repo / keep).parent.is_dir() or not any((repo / keep).parent.iterdir()):
            write(keep, "")
    if _append_lines(repo / ".gitignore", ["docs/.gc-report-*.md"], dry):
        out["written"].append(".gitignore (gc reports)")
    if reviewing(config) and _append_lines(repo / ".gitignore", [".poise/"], dry):
        out["written"].append(".gitignore (plan review sessions)")
    if _append_lines(repo / ".gitattributes", ["docs/exec-plans/log.md merge=union", "docs/exec-plans/index.md merge=union"], dry):
        out["written"].append(".gitattributes (union merges)")

    for dest in [*REVIEW_FILES, *sorted(name for name in recorded if name.startswith(SLOP_DEST))]:
        target = repo / dest
        if dest in files or not target.is_file():
            continue
        if force or _sha(target.read_text(errors="ignore")) == recorded.get(dest):
            if not dry:
                target.unlink()
            out["removed"].append(dest)
        else:
            out["notes"].append(f"{dest} was edited by hand and is no longer used: delete it, or run with --force.")
    for dest in OBSOLETE:
        if (repo / dest).is_file():
            if not dry:
                (repo / dest).unlink()
            out["removed"].append(dest)
    root = repo / SLOP_DEST
    if not dry and root.is_dir() and any(dest.startswith(SLOP_DEST) for dest in out["removed"]):
        # Folders the removed rule files leave empty, bytecode caches aside.
        for folder in sorted((path for path in root.rglob("*") if path.is_dir()), key=lambda path: -len(path.parts)) + [root]:
            if folder.name == "__pycache__":
                shutil.rmtree(folder, ignore_errors=True)
            elif folder.is_dir() and not any(folder.iterdir()):
                folder.rmdir()
    lefthook = repo / "lefthook.yml"
    if "lefthook.yml" in out["kept"] and "post_edit.py" not in lefthook.read_text(errors="ignore"):
        out["notes"].append("lefthook.yml is yours and was kept. The current template runs one `checks` job "
                            "(scripts/post_edit.py {staged_files}); compare with templates/core/lefthook.yml.tmpl.")
    opencode = repo / ".opencode/opencode.json"
    if opencode.is_file() and '"permissions"' in opencode.read_text(errors="ignore"):
        out["notes"].append(".opencode/opencode.json has a `permissions` block. OpenCode 1.x refuses to start "
                            "with it (it wants `permission`); remove or rename it.")

    if not dry:
        config["poise_version"] = version()
        (repo / "poise.json").write_text(json.dumps(config, indent=2, ensure_ascii=False) + "\n")
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(json.dumps({"poise_version": version(), "files": files}, indent=2, sort_keys=True) + "\n")
        if (repo / "scripts/check_okf.py").is_file():
            subprocess.run([sys.executable, "scripts/check_okf.py", "--write-index"], cwd=repo,
                           capture_output=True, check=False)
    return out


# ── Loading and checking a config ────────────────────────────────────────────

def load(repo: Path) -> dict:
    path = repo / "poise.json"
    try:
        given = json.loads(path.read_text())
    except OSError:
        raise SystemExit(f"poise: {path} not found. Run `poise.py detect --repo {repo} --write`, fill in the "
                         "layers and rules, then run init.")
    except ValueError as error:
        raise SystemExit(f"poise: {path} is not valid JSON: {error}")
    config = detect(repo)
    for key, value in given.items():
        if isinstance(value, dict) and isinstance(config.get(key), dict):
            config[key].update(value)
        else:
            config[key] = value
    return config


def problems(config: dict) -> list[str]:
    found = []
    unknown = [agent for agent in config["agents"] if agent not in AGENTS]
    if unknown:
        found.append(f"agents: unknown {unknown}; use any of {list(AGENTS)}")
    if not isinstance(config["layers"], list) or not all(isinstance(layer, str) for layer in config["layers"]):
        found.append("layers: must be a list of directory names, most basic layer first")
    for rule in config["restricted_packages"]:
        if not (isinstance(rule, dict) and rule.get("package") and rule.get("allowed_layers") and rule.get("remediation")):
            found.append(f"restricted_packages: each entry needs package, allowed_layers and remediation ({rule})")
        elif set(rule["allowed_layers"]) - set(config["layers"]) - set(config["cross_cutting"]):
            found.append(f"restricted_packages: {rule['package']} names a layer that is not in `layers`")
    for rule in config["forbidden_packages"]:
        if not (isinstance(rule, dict) and rule.get("package") and rule.get("remediation")):
            found.append(f"forbidden_packages: each entry needs package and remediation ({rule})")
    for rule in config["style"]["banned_logging"]:
        try:
            re.compile(rule["pattern"])
        except (re.error, KeyError, TypeError):
            found.append(f"style.banned_logging: bad entry {rule}")
    if not isinstance(config["plan_gate"].get("review", False), bool):
        found.append("plan_gate.review: must be true or false")
    for check in config["checks"]:
        if not (isinstance(check, dict) and check.get("command") and isinstance(check.get("args"), list)
                and isinstance(check.get("extensions"), list)):
            found.append(f"checks: each entry needs extensions, command and args ({check})")
    found += [f"slop_guard.{line}" for line in slop.problems(config.get("slop_guard", {}))]
    return found


def unfilled(repo: Path) -> dict[str, list[str]]:
    """Placeholders left for the agent in the authored files."""
    found: dict[str, list[str]] = {}
    paths = [repo / "AGENTS.md", repo / "WORKFLOW.md", *sorted((repo / "docs").rglob("*.md"))]
    for path in paths:
        if path.is_file():
            names = sorted(set(PLACEHOLDER.findall(path.read_text(errors="ignore"))))
            if names:
                found[str(path.relative_to(repo))] = names
    return found


# ── Commands ─────────────────────────────────────────────────────────────────

def _report(out: dict[str, list[str]], dry: bool) -> None:
    labels = {"written": "would write" if dry else "wrote", "removed": "would remove" if dry else "removed",
              "skipped": "edited by hand, left alone (--force replaces)"}
    for key, label in labels.items():
        if out[key]:
            print(f"{label} ({len(out[key])}):")
            for name in out[key]:
                print(f"  {name}")
    if out["unchanged"]:
        print(f"already current: {len(out['unchanged'])} managed file(s)")
    if out["kept"]:
        print(f"yours, never overwritten: {len(out['kept'])} file(s) (AGENTS.md, docs/, Makefile, lefthook.yml)")
    for note in out["notes"]:
        print(f"NOTE: {note}")


def command_line() -> str:
    """How to install the `poise` command, with the dashboard, when it is missing or older than this skill."""
    home = Path.home()
    launcher, package = home / ".local/bin/poise", home / ".local/share/poise/poise_dashboard/__init__.py"
    try:
        if launcher.exists() and "poise_dashboard" not in launcher.read_text(errors="replace"):
            return ""  # another program has this name, and is left alone
        found = re.search(r'^__version__ = "([^"]+)"', package.read_text(), re.MULTILINE)
    except OSError:
        found = None
    numbers = lambda text: tuple(int(part) for part in re.findall(r"\d+", text)[:3])  # noqa: E731
    if found and launcher.exists() and numbers(found.group(1)) >= numbers(version()):
        return ""
    root = SKILL.parent  # a plugin, a clone and the npm package have the dashboard next to the skill
    if (root / "install.sh").is_file() and (root / "dashboard/poise_dashboard").is_dir():
        return f'POISE_SRC="{root}" sh "{root}/install.sh" --command'
    return f"npx poise-harness@{version()} --command"


def _command() -> None:
    line = command_line()
    if line:
        print(f"\nThe poise command, which opens the dashboard, is missing or older than this poise. Install it:\n  {line}")


def _todo(repo: Path) -> int:
    pending = unfilled(repo)
    if pending:
        print("\nLeft for you to fill in (these need judgment, not copying):")
        for path, names in pending.items():
            print(f"  {path}: {', '.join(names)}")
    return len(pending)


def cmd_detect(args: argparse.Namespace) -> int:
    repo = Path(args.repo).resolve()
    config = adopt(repo) if (repo / "scripts/check_architecture.py").is_file() and not (repo / "poise.json").exists() else detect(repo)
    text = json.dumps(config, indent=2, ensure_ascii=False) + "\n"
    if args.write:
        if (repo / "poise.json").exists():
            raise SystemExit("poise: poise.json already exists; edit it instead.")
        (repo / "poise.json").write_text(text)
        print(f"wrote {repo / 'poise.json'}", file=sys.stderr)
    else:
        print(text, end="")
    dirs = source_dirs(repo)
    if dirs:
        print("Source directories (candidates for `layers`, most basic first): " + ", ".join(dirs), file=sys.stderr)
    if not config["checks"]:
        print("No formatter or linter found for `checks`; add them to poise.json if the repo has any.", file=sys.stderr)
    return 0


def cmd_init(args: argparse.Namespace) -> int:
    repo = Path(args.repo).resolve()
    config = load(repo)
    if args.agents:
        config["agents"] = [agent.strip() for agent in args.agents.split(",") if agent.strip()]
    found = problems(config)
    if found:
        print("poise.json needs fixing first:\n" + "\n".join(f"  - {line}" for line in found))
        return 1
    _report(apply(repo, config, force=args.force), False)
    _todo(repo)
    print(f"\nHarness {version()} written. Next: fill the placeholders above, then `poise.py doctor --repo {repo}`.")
    _command()
    return 0


def cmd_upgrade(args: argparse.Namespace) -> int:
    repo = Path(args.repo).resolve()
    if not (repo / "poise.json").exists():
        if not (repo / "scripts/check_architecture.py").is_file():
            raise SystemExit(f"poise: no harness found in {repo}. Use detect and init.")
        config = adopt(repo)
        print("No poise.json: this harness predates it. Rules were read from the old linters:")
        print(f"  layers: {' → '.join(config['layers']) or '(none found)'}; "
              f"{len(config['restricted_packages'])} restricted, {len(config['forbidden_packages'])} forbidden package(s)")
        if not args.dry_run:
            (repo / "poise.json").write_text(json.dumps(config, indent=2, ensure_ascii=False) + "\n")
    config = load(repo) if (repo / "poise.json").exists() else config
    found = problems(config)
    if found:
        print("poise.json needs fixing first:\n" + "\n".join(f"  - {line}" for line in found))
        return 1
    before = config.get("poise_version") or "unknown"
    _report(apply(repo, config, force=args.force, dry=args.dry_run), args.dry_run)
    print(f"\n{'Would upgrade' if args.dry_run else 'Upgraded'} harness {before} → {version()}.")
    if not args.dry_run:
        _command()
    return 0


def slop_issues(repo: Path, config: dict) -> list[str]:
    """What keeps slop-guard from checking what it was switched on for."""
    settings = slop.Settings.read(config.get("slop_guard"))
    issues = []
    source = set(config["style"]["source_extensions"])
    for language, known in slop.LANGUAGES.items():
        chosen = settings.of(language)
        if not chosen.groups:
            continue
        names = {name for rules in slop.rule_names(language, SLOP_OXLINT).values() for name in rules}
        unknown = sorted((set(chosen.ignore) | set(chosen.options)) - names)
        if unknown:
            issues.append(f"slop_guard.{language}: {', '.join(unknown)} is no {known['name']} rule of slop-guard "
                          "(`python3 scripts/check_slop.py --rules` lists them)")
        if not known["extensions"] & source:
            issues.append(f"slop_guard.{language} names groups, but `style.source_extensions` has no {known['name']} "
                          f"ending ({', '.join(sorted(known['extensions']))}), so no file is checked")
    if settings.typescript.groups:
        binary = slop.oxlint_binary(repo)
        if binary is None:
            issues.append("slop_guard: oxlint is not installed in this project, so TypeScript and JavaScript files are "
                          "not checked: add `oxlint` and `@oxlint/plugins` as development dependencies")
        elif not (binary.parent.parent / "@oxlint" / "plugins").is_dir():
            issues.append("slop_guard: `@oxlint/plugins` is not installed next to oxlint, so the TypeScript and "
                          "JavaScript rules cannot load: add it as a development dependency")
    return issues


def _harness_script(repo: Path, name: str):
    """A harness script run straight from its template, as if it already sat in this repo's scripts/."""
    module = types.ModuleType(name)
    module.__file__ = str(repo / "scripts" / f"{name}.py")
    sys.modules[name] = module
    exec(compile((TEMPLATES / "core/scripts" / f"{name}.py.tmpl").read_text(), module.__file__, "exec"), module.__dict__)
    return module


def cmd_slop(args: argparse.Namespace) -> int:
    """What slop-guard would report here, per group and rule, with or without a harness. Changes nothing."""
    if args.catalog:
        print(json.dumps(slop.catalog(SLOP_OXLINT), indent=1, ensure_ascii=False))
        return 0
    repo = Path(args.repo).resolve()
    config = load(repo) if (repo / "poise.json").exists() else detect(repo)
    settings = slop.Settings.read(config.get("slop_guard"))
    # Before a harness exists the source endings are a guess: count every language the rules read.
    known = slop.PYTHON_EXTENSIONS | slop.OXLINT_EXTENSIONS
    extensions = known & set(config["style"]["source_extensions"]) if (repo / "poise.json").exists() else known
    files = _harness_script(repo, "_source").walk(set(extensions))
    every = slop.everything(settings)
    found, unread = slop.check_python([f for f in files if f.suffix in slop.PYTHON_EXTENSIONS], every.python)
    scripts = [f for f in files if f.suffix in slop.OXLINT_EXTENSIONS]
    # The plugin imports `@oxlint/plugins`, which Node finds from where the plugin file sits: inside the project.
    with tempfile.TemporaryDirectory(prefix=".poise-slop-", dir=repo) as copy:
        plugin = Path(copy) / "oxlint"
        if scripts:
            shutil.copytree(SLOP_OXLINT, plugin)
        more, problem = slop.check_oxlint(scripts, every.typescript, repo, plugin_dir=plugin)
    print(slop.count_report([*found, *more], len(files), settings, SLOP_OXLINT))
    if problem:
        print(f"\nNot counted: {len(scripts)} TypeScript / JavaScript file(s). {problem[0].upper()}{problem[1:]}: "
              "add `oxlint` and `@oxlint/plugins` as development dependencies, then run this again.")
    for path, reason in unread:
        print(f"\nNot counted: {path.relative_to(repo)} ({reason}).")
    print("\nSwitch groups on per language in `slop_guard` of poise.json (`python.groups`, `typescript.groups`), "
          "then run init or upgrade.")
    return 0


def cmd_doctor(args: argparse.Namespace) -> int:
    repo = Path(args.repo).resolve()
    config = load(repo)
    issues = [f"poise.json: {line}" for line in problems(config)]
    if config.get("poise_version") != version():
        issues.append(f"harness is {config.get('poise_version') or 'unknown'}, poise is {version()}: run upgrade")
    out = apply(repo, config, dry=True)
    rules = [name for name in out["written"] if name.startswith(SLOP_DEST)]
    issues += [f"missing or out of date: {name}" for name in out["written"] if name not in rules]
    if rules:
        issues.append(f"slop-guard is switched on, but {len(rules)} of its files in {SLOP_DEST} are missing or out of "
                      "date: run upgrade")
    issues += slop_issues(repo, config)
    issues += [f"edited by hand (upgrade will leave it alone): {name}" for name in out["skipped"]]
    issues += out["notes"]
    if not config["layers"]:
        issues.append("poise.json: `layers` is empty, so boundaries are not checked")
    for check in config["checks"]:
        if not shutil.which(check["command"]):
            issues.append(f"checks: `{check['command']}` is not installed")
    if not shutil.which("lefthook"):
        issues.append("lefthook is not installed, so the commit-time checks do not run (https://lefthook.dev)")
    elif (repo / ".git").exists() and not (repo / ".git/hooks/pre-commit").exists():
        issues.append("git hooks are not installed: run `lefthook install`")
    agents_md = repo / "AGENTS.md"
    if agents_md.is_file() and len(agents_md.read_text(errors="ignore").splitlines()) > 100:
        issues.append("AGENTS.md is over 100 lines: move detail into docs/ and link to it")
    for issue in issues:
        print(f"- {issue}")
    pending = _todo(repo)
    if not issues and not pending:
        print(f"Harness {version()} is complete and current.")
    return 1 if issues or pending else 0


def main() -> int:
    parser = argparse.ArgumentParser(prog="poise.py", description="Generate, upgrade and check an agent harness.")
    sub = parser.add_subparsers(dest="command", required=True)
    for name, handler in (("detect", cmd_detect), ("init", cmd_init), ("upgrade", cmd_upgrade), ("doctor", cmd_doctor),
                          ("slop", cmd_slop)):
        command = sub.add_parser(name)
        command.add_argument("--repo", default=".")
        command.set_defaults(handler=handler)
        if name == "detect":
            command.add_argument("--write", action="store_true")
        if name == "init":
            command.add_argument("--agents", help="comma-separated: " + ",".join(AGENTS))
        if name in ("init", "upgrade"):
            command.add_argument("--force", action="store_true")
        if name == "upgrade":
            command.add_argument("--dry-run", action="store_true")
        if name == "slop":
            command.add_argument("--catalog", action="store_true", help="print every language, group and rule as JSON")
    args = parser.parse_args()
    return args.handler(args)


if __name__ == "__main__":
    sys.exit(main())
