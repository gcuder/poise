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
from datetime import datetime, timedelta, timezone
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
TEMPLATES = SKILL / "templates"
AGENTS = ("claude-code", "codex", "opencode", "pi")
AGENT_DIRS = {"claude-code": ".claude", "codex": ".codex", "opencode": ".opencode", "pi": ".pi"}
MANIFEST = "scripts/.poise-manifest.json"
PLACEHOLDER = re.compile(r"\{\{([A-Z_]+)\}\}")
# Files earlier poise versions generated and this one no longer ships.
OBSOLETE = ("scripts/migrate_okf.py", ".pi/hooks/archive_plans.py")
CODEX_BEGIN, CODEX_END = "# >>> poise hooks >>>", "# <<< poise hooks <<<"
CODEX_OWNED = re.compile(r"\.codex/hooks/(session_start|user_prompt_submit|stop_nudge|pre_bash|pre_edit|post_edit)\.sh")
CLAUDE_OWNED = re.compile(r"\.claude/hooks/[a-z_]+\.sh")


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
        "guard": {"dangerous": [], "secrets": []},
        "plan_gate": {"threshold": 2, "stale_days": 30, "commit": "agent"},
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
        managed = dest.startswith(("scripts/", "tests/")) or dest == "poise.mk"
        items.append((dest, template, "managed" if managed else "once"))
    special = {".claude/settings.json": "claude", ".codex/config.toml": "codex",
               ".opencode/opencode.json": "opencode", "WORKFLOW.md": "once"}
    for agent in config["agents"]:
        base = TEMPLATES / "agents" / agent
        for template in _under(base):
            dest = _dest(template.relative_to(base))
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
    for key, value in json.loads(ours).items():
        if key == "instructions":
            config[key] = list(dict.fromkeys([*config.get(key, []), *value]))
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
            text = MERGES[kind](current or "", text)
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
    for keep in ("docs/exec-plans/active/.gitkeep", "docs/exec-plans/completed/.gitkeep", "docs/decisions/.gitkeep"):
        if not (repo / keep).parent.is_dir() or not any((repo / keep).parent.iterdir()):
            write(keep, "")
    if _append_lines(repo / ".gitignore", ["docs/.gc-report-*.md"], dry):
        out["written"].append(".gitignore (gc reports)")
    if _append_lines(repo / ".gitattributes", ["docs/exec-plans/log.md merge=union", "docs/exec-plans/index.md merge=union"], dry):
        out["written"].append(".gitattributes (union merges)")

    for dest in OBSOLETE:
        if (repo / dest).is_file():
            if not dry:
                (repo / dest).unlink()
            out["removed"].append(dest)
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
    for check in config["checks"]:
        if not (isinstance(check, dict) and check.get("command") and isinstance(check.get("args"), list)
                and isinstance(check.get("extensions"), list)):
            found.append(f"checks: each entry needs extensions, command and args ({check})")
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
    return 0


def cmd_doctor(args: argparse.Namespace) -> int:
    repo = Path(args.repo).resolve()
    config = load(repo)
    issues = [f"poise.json: {line}" for line in problems(config)]
    if config.get("poise_version") != version():
        issues.append(f"harness is {config.get('poise_version') or 'unknown'}, poise is {version()}: run upgrade")
    out = apply(repo, config, dry=True)
    issues += [f"missing or out of date: {name}" for name in out["written"]]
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
    for name, handler in (("detect", cmd_detect), ("init", cmd_init), ("upgrade", cmd_upgrade), ("doctor", cmd_doctor)):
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
    args = parser.parse_args()
    return args.handler(args)


if __name__ == "__main__":
    sys.exit(main())
