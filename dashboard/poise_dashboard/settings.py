"""poise.json as the settings page edits it: change, check, compare, save.

An edit is a list of changed keys, applied to the file as it is on disk, so
keys the page does not know stay as they are. The text is written the way
poise.py writes it, and only if nobody changed the file in the meantime.
"""

from __future__ import annotations

import difflib
import hashlib
import json
import os
import re
from pathlib import Path

AGENTS = ("claude-code", "codex", "opencode", "pi")
COMMIT_MODES = ("agent", "block")
# Poise reads these while it writes files. Everything else counts from the next edit on.
ON_UPGRADE = ("repo_name", "description", "language", "agents", "commands", "plan_gate.review",
              "slop_guard.python", "slop_guard.typescript")


def _slop_rules() -> dict[str, dict[str, list[str]]]:
    """Language → group → rule names of slop-guard, from the catalogue the settings page shows."""
    text = (Path(__file__).parent / "static" / "slop-rules.js").read_text(encoding="utf-8")
    catalog = json.loads(text[text.index("export default ") + len("export default "):].rstrip().rstrip(";"))
    return {language["id"]: {group["id"]: [rule["name"] for rule in group["rules"]] for group in language["groups"]}
            for language in catalog}


SLOP_RULES = _slop_rules()
# AGENTS.md repeats these rules in words, and it is the user's own file.
IN_PROSE = ("layers", "cross_cutting", "restricted_packages", "forbidden_packages", "style")
EDITABLE = {
    "repo_name", "description", "language", "agents", "layers", "cross_cutting", "restricted_packages", "forbidden_packages",
    "style.max_file_lines", "style.source_extensions", "style.banned_logging", "style.logger_hint", "style.naming_rules",
    "style.component_rules", "commands.run", "commands.test", "commands.lint", "commands.typecheck", "commands.format",
    "commands.deploy", "checks", "check_timeout_seconds", "slop_guard.python", "slop_guard.typescript", "slop_guard.tests",
    "guard.dangerous", "guard.secrets", "plan_gate.threshold",
    "plan_gate.stale_days", "plan_gate.commit", "plan_gate.review", "docs.frontmatter",
}


class Refused(Exception):
    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


def digest(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def read(repo: Path) -> tuple[str, dict]:
    try:
        text = (repo / "poise.json").read_text(encoding="utf-8")
        config = json.loads(text)
    except (OSError, ValueError) as error:
        raise Refused(f"poise.json cannot be read: {error}. Fix it in your editor first.", 409) from error
    if not isinstance(config, dict):
        raise Refused("poise.json must hold one JSON object. Fix it in your editor first.", 409)
    return text, config


def change(config: dict, changes: object) -> dict:
    """The config with each `{"path": "plan_gate.review", "value": …}` applied."""
    if not isinstance(changes, list):
        raise Refused("changes must be a list")
    for item in changes:
        path = item.get("path") if isinstance(item, dict) else None
        if path not in EDITABLE or "value" not in item:
            raise Refused(f"{path!r} is not a setting of this page")
        top, _, key = path.partition(".")
        if not key:
            config[top] = item["value"]
            continue
        if not isinstance(config.get(top), dict):
            config[top] = {}
        config[top][key] = item["value"]
    return config


# ── what poise accepts ───────────────────────────────────────────────────────

def _pattern(value: object) -> str:
    if not isinstance(value, str) or not value:
        return "Enter a regular expression."
    try:
        re.compile(value)
    except re.error as error:
        return f"Not a valid regular expression: {error}."
    return ""


def _filled(value: object) -> str:
    return "" if isinstance(value, str) and value.strip() else "Fill this in."


def _one_of(*options: str):
    return lambda value: "" if value in options else f"Use one of: {', '.join(options)}."


def _words(value: object, empty: bool = False) -> str:
    if not isinstance(value, list) or not all(isinstance(word, str) and word.strip() for word in value):
        return "Use a list of names, none of them empty."
    if len(set(value)) < len(value):
        return "A name appears twice."
    return "" if value or empty else "Add at least one."


def _argv(value: object) -> str:
    return "" if isinstance(value, list) and all(isinstance(word, str) for word in value) else "Use a list of arguments."


# The lists of objects: every field that is needed, and how it is checked.
ROWS = {
    "restricted_packages": {"package": _filled, "allowed_layers": _words, "remediation": _filled},
    "forbidden_packages": {"package": _filled, "remediation": _filled},
    "style.banned_logging": {"pattern": _pattern, "label": _filled},
    "style.naming_rules": {"glob": _filled, "symbol_regex": _pattern, "check": _one_of("class", "function", "filename"), "hint": _filled},
    "style.component_rules": {"glob": _filled, "required": _pattern, "hint": _filled},
    "checks": {"extensions": _words, "command": _filled, "args": _argv},
}


def problems(config: dict) -> dict[str, str]:
    """Setting → what is wrong with it. Rows are named `checks.0.command`."""
    found: dict[str, str] = {}

    def value_of(path: str) -> object:
        top, _, key = path.partition(".")
        value = config.get(top)
        return value.get(key) if key and isinstance(value, dict) else None if key else value

    def note(path: str, message: str) -> None:
        if message:
            found.setdefault(path, message)

    for path, fields in ROWS.items():
        rows = value_of(path)
        if rows is None:
            continue
        if not isinstance(rows, list):
            note(path, "Must be a list.")
            continue
        for n, row in enumerate(rows):
            for field, check in fields.items():
                value = row.get(field) if isinstance(row, dict) else None
                if field == "check" and value is None:
                    continue  # poise reads a missing one as "class"
                note(f"{path}.{n}.{field}", check(value))
    for path in ("layers", "cross_cutting"):
        if value_of(path) is not None:
            note(path, _words(value_of(path), empty=True))
    if "layers" not in found and "cross_cutting" not in found:
        layers, cross = config.get("layers") or [], config.get("cross_cutting") or []
        both = sorted(set(layers) & set(cross))
        note("cross_cutting", f"{', '.join(both)} is a layer already." if both else "")
        for n, rule in enumerate(config.get("restricted_packages") or []):
            path = f"restricted_packages.{n}.allowed_layers"
            unknown = [] if path in found else sorted(set(rule["allowed_layers"]) - set(layers) - set(cross))
            note(path, f"{', '.join(unknown)} is not in the layers." if unknown else "")
    if value_of("agents") is not None:
        agents = value_of("agents")
        note("agents", _words(agents, empty=True) or ("" if set(agents) <= set(AGENTS) else f"Use any of: {', '.join(AGENTS)}."))
    if value_of("style.source_extensions") is not None:
        extensions = value_of("style.source_extensions")
        note("style.source_extensions", _words(extensions, empty=True)
             or ("" if all(ext.startswith(".") for ext in extensions) else "Start every ending with a dot, such as .py."))
    for path in ("guard.dangerous", "guard.secrets"):
        for pattern in value_of(path) or []:
            note(path, _pattern(pattern) and f"{pattern}: {_pattern(pattern)}")
    slop = config.get("slop_guard")
    if slop is not None and not isinstance(slop, dict):
        note("slop_guard.python", "slop_guard must hold one entry per language.")
    elif slop is not None:
        if any(key in slop for key in ("groups", "ignore", "options")):
            note("slop_guard.python", "Groups and rules are set per language. Fix slop_guard in poise.json.")
        for language, known in SLOP_RULES.items():
            path, given = f"slop_guard.{language}", slop.get(language, {})
            if not isinstance(given, dict):
                note(path, "Must hold groups, ignore and options.")
                continue
            groups, ignore, options = given.get("groups", []), given.get("ignore", []), given.get("options", {})
            note(path, _words(groups, empty=True) or ("" if set(groups) <= set(known) else f"Use any of these groups: {', '.join(known)}."))
            note(path, _words(ignore, empty=True) and "The rules left out must be a list of rule names.")
            if not isinstance(options, dict) or not all(isinstance(value, dict) for value in options.values()):
                note(path, "options must map a rule name to its options. Fix it in poise.json.")
        if "tests" in slop and not isinstance(slop["tests"], bool):
            note("slop_guard.tests", "Must be on or off.")
    for path, least in (("style.max_file_lines", 1), ("plan_gate.threshold", 0), ("plan_gate.stale_days", 1), ("check_timeout_seconds", 1)):
        value = value_of(path)
        if value is not None and (isinstance(value, bool) or not isinstance(value, int) or value < least):
            note(path, f"Use a whole number, {least} or more.")
    for path in ("plan_gate.review", "docs.frontmatter"):
        if value_of(path) is not None and not isinstance(value_of(path), bool):
            note(path, "Must be on or off.")
    if value_of("plan_gate.commit") is not None:
        note("plan_gate.commit", _one_of(*COMMIT_MODES)(value_of("plan_gate.commit")))
    for path in ("repo_name", "description", "language", "style.logger_hint", *(p for p in EDITABLE if p.startswith("commands."))):
        value = value_of(path)
        if value is not None and (not isinstance(value, str) or "\n" in value):
            note(path, "Use one line of text.")
    if "repo_name" in config:
        note("repo_name", _filled(config["repo_name"]))
    return found


# ── preview and save ─────────────────────────────────────────────────────────

def prepare(repo: Path, changes: object) -> tuple[str, str, dict]:
    before, config = read(repo)
    old = problems(config)
    config = change(config, changes)
    after = json.dumps(config, indent=2, ensure_ascii=False) + "\n"
    touched = [item["path"] for item in changes]  # type: ignore[union-attr]

    def any_of(names: tuple[str, ...]) -> bool:
        return any(path == name or path.startswith(f"{name}.") for path in touched for name in names)

    # What was wrong before and was not touched must not keep an unrelated change from being saved.
    wrong = {path: message for path, message in problems(config).items()
             if old.get(path) != message or any(path == name or path.startswith(f"{name}.") for name in touched)}
    diff = list(difflib.unified_diff(before.splitlines(), after.splitlines(), lineterm="", n=2))[2:]
    return before, after, {"digest": digest(before), "problems": wrong, "diff": diff, "text": after,
                           "upgrade": any_of(ON_UPGRADE), "prose": any_of(IN_PROSE)}


def save(repo: Path, changes: object, seen: object) -> dict:
    """Write the changes, if the file is still the one that was compared."""
    before, after, preview = prepare(repo, changes)
    if preview["digest"] != seen:
        raise Refused("poise.json changed since you looked at the changes. Look at them again.", 409)
    if preview["problems"]:
        path, message = next(iter(preview["problems"].items()))
        raise Refused(f"{path}: {message}")
    target = repo / "poise.json"
    scratch = target.with_name(f".poise.json.{os.getpid()}.tmp")
    try:
        scratch.write_text(after, encoding="utf-8")
        scratch.chmod(target.stat().st_mode & 0o777)
        os.replace(scratch, target.resolve())
    except OSError as error:
        scratch.unlink(missing_ok=True)
        raise Refused(f"poise.json could not be written: {error}", 500) from error
    return {"saved": True, "upgrade": preview["upgrade"], "prose": preview["prose"]}
