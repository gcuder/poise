"""Run the selected rules over files, whatever their language.

Python files are checked in this process with `ast`. TypeScript and JavaScript
files are checked by the Oxlint plugin in `oxlint/` next to this package, run
by the project's own oxlint with a config written for that one run, so the
project's lint configuration is neither read nor changed.
"""

from __future__ import annotations

import json
import re
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping, Sequence

from .diagnostics import Diagnostic
from .registry import check_file
from .rules import GROUPS

PYTHON_EXTENSIONS = frozenset({".py"})
OXLINT_EXTENSIONS = frozenset({".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"})
# Group → (plugin name, its entry file below the plugin directory).
OXLINT_PLUGINS = {
    "evidence": ("slop-guard", "index.ts"),
    "smells": ("slop-guard-smells", "smells/index.ts"),
    "effect": ("slop-guard-effect", "effect/index.ts"),
}
OXLINT_DIR = Path(__file__).resolve().parent / "oxlint"
OXLINT_RULE = re.compile(r'^\s*"([a-z0-9-]+)":\s*\w+Rule,', re.MULTILINE)
OXLINT_CODE = re.compile(r"^(slop-guard[a-z-]*)\(([a-z0-9-]+)\)$")
OXLINT_BATCH = 200


# The languages the rules read: what a project calls them in `slop_guard`, and how they are told apart.
LANGUAGES = {
    "python": {"name": "Python", "extensions": PYTHON_EXTENSIONS},
    "typescript": {"name": "TypeScript and JavaScript", "extensions": OXLINT_EXTENSIONS},
}
ABOUT = {
    "evidence": "Untyped inputs and returns, unchecked casts, swallowed exceptions.",
    "correctness": "Code that misbehaves at runtime: bare except, mutable defaults, shadowed builtins.",
    "maintainability": "global, wildcard imports, single-letter names.",
    "readability": "Comparisons to None and True, loops that should be comprehensions.",
    "security": "Calls to exec.",
    "performance": "Membership tests against a list or tuple.",
    "smells": "Long methods and parameter lists, large classes, duplicate code.",
    "effect": "Effect service constructors imported directly. Only for projects that use Effect.",
}


def group_names(language: str) -> list[str]:
    """The groups a project can switch on for one language."""
    return list(GROUPS) if language == "python" else list(OXLINT_PLUGINS) if language == "typescript" else []


@dataclass(frozen=True)
class Selection:
    """What a project asked for in one language: the groups in force, rules left out, and per-rule options."""

    groups: tuple[str, ...] = ()
    ignore: frozenset[str] = frozenset()
    options: Mapping[str, Mapping[str, object]] = field(default_factory=dict)

    @classmethod
    def read(cls, value: object) -> "Selection":
        if not isinstance(value, dict):
            return cls()
        groups, ignore, options = value.get("groups"), value.get("ignore"), value.get("options")
        return cls(
            groups=tuple(name for name in groups if isinstance(name, str)) if isinstance(groups, list) else (),
            ignore=frozenset(name for name in ignore if isinstance(name, str)) if isinstance(ignore, list) else frozenset(),
            options={
                name: dict(values) for name, values in options.items() if isinstance(values, dict)
            } if isinstance(options, dict) else {},
        )


@dataclass(frozen=True)
class Settings:
    """The `slop_guard` object of poise.json: one selection per language, and whether tests are checked."""

    python: Selection = Selection()
    typescript: Selection = Selection()
    tests: bool = False

    @classmethod
    def read(cls, value: object) -> "Settings":
        """Build settings from poise.json, ignoring what is malformed."""
        if not isinstance(value, dict):
            return cls()
        return cls(
            python=Selection.read(value.get("python")),
            typescript=Selection.read(value.get("typescript")),
            tests=value.get("tests") is True,
        )

    def of(self, language: str) -> Selection:
        return self.python if language == "python" else self.typescript if language == "typescript" else Selection()

    @property
    def on(self) -> bool:
        return any(self.of(language).groups for language in LANGUAGES)

    def summary(self) -> str:
        """The groups in force, by language, as one line."""
        return "; ".join(
            f"{LANGUAGES[language]['name']}: {', '.join(self.of(language).groups)}"
            for language in LANGUAGES
            if self.of(language).groups
        )


def problems(value: object) -> list[str]:
    """What is wrong with a `slop_guard` object, in words a person can act on."""
    if not isinstance(value, dict):
        return ["must be an object with one entry per language, `python` and `typescript`"]
    found: list[str] = []
    if any(key in value for key in ("groups", "ignore", "options")):
        found.append("groups, ignore and options are set per language: put them under `python` or `typescript`")
    for language in LANGUAGES:
        given = value.get(language, {})
        if not isinstance(given, dict):
            found.append(f"{language}: must be an object with `groups`, `ignore` and `options`")
            continue
        groups, ignore, options = given.get("groups", []), given.get("ignore", []), given.get("options", {})
        if not isinstance(groups, list) or not all(isinstance(name, str) for name in groups):
            found.append(f"{language}.groups: must be a list of group names")
        else:
            unknown = sorted(set(groups) - set(group_names(language)))
            if unknown:
                found.append(f"{language}.groups: unknown {unknown}; use any of {group_names(language)}")
        if not isinstance(ignore, list) or not all(isinstance(name, str) for name in ignore):
            found.append(f"{language}.ignore: must be a list of rule names")
        if not isinstance(options, dict) or not all(isinstance(values, dict) for values in options.values()):
            found.append(f"{language}.options: must map a rule name to an object of its options")
    if "tests" in value and not isinstance(value["tests"], bool):
        found.append("tests: must be true or false")
    return found


# ── Python ───────────────────────────────────────────────────────────────────


def python_rules(settings: Selection) -> list[type]:
    """The Python rule classes a selection names, in group order."""
    return [
        rule
        for group in dict.fromkeys(settings.groups)
        for rule in GROUPS.get(group, ())
        if rule.name not in settings.ignore
    ]


def check_python(paths: Sequence[Path], settings: Selection) -> tuple[list[Diagnostic], list[tuple[Path, str]]]:
    """Findings in Python files, and each file this interpreter could not read, with the reason."""
    rules = python_rules(settings)
    findings: list[Diagnostic] = []
    unread: list[tuple[Path, str]] = []
    if not rules:
        return findings, unread
    for path in paths:
        try:
            findings.extend(check_file(path, rules, settings.options))
        except SyntaxError as error:
            unread.append((path, f"line {error.lineno}: {error.msg}"))
        except (OSError, UnicodeDecodeError, ValueError) as error:
            unread.append((path, str(error)))
    return findings, unread


# ── TypeScript and JavaScript ────────────────────────────────────────────────


def oxlint_rule_names(plugin_dir: Path = OXLINT_DIR) -> dict[str, list[str]]:
    """Group → the rule names its plugin registers, read from the plugin's entry file."""
    names: dict[str, list[str]] = {}
    for group, (_, entry) in OXLINT_PLUGINS.items():
        try:
            names[group] = OXLINT_RULE.findall((plugin_dir / entry).read_text(encoding="utf-8"))
        except OSError:
            names[group] = []
    return names


def _camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(part.capitalize() for part in rest)


def oxlint_config(settings: Selection, plugin_dir: Path = OXLINT_DIR) -> dict[str, object]:
    """An Oxlint config that runs the selected rules of this plugin and nothing else."""
    registered = oxlint_rule_names(plugin_dir)
    plugins: list[dict[str, str]] = []
    rules: dict[str, object] = {}
    for group in dict.fromkeys(settings.groups):
        if group not in OXLINT_PLUGINS:
            continue
        plugin, entry = OXLINT_PLUGINS[group]
        chosen = [name for name in registered[group] if name not in settings.ignore]
        if not chosen:
            continue
        plugins.append({"name": plugin, "specifier": str(plugin_dir / entry)})
        for name in chosen:
            given = settings.options.get(name)
            rules[f"{plugin}/{name}"] = ["error", {_camel(key): value for key, value in given.items()}] if given else "error"
    return {"plugins": [], "categories": {"correctness": "off"}, "jsPlugins": plugins, "rules": rules}


def oxlint_binary(root: Path) -> Path | None:
    """The project's oxlint: the nearest node_modules/.bin at or above the repository root."""
    for directory in [root, *root.parents]:
        candidate = directory / "node_modules" / ".bin" / "oxlint"
        if candidate.is_file():
            return candidate
    return None


def check_oxlint(
    paths: Sequence[Path], settings: Selection, root: Path, plugin_dir: Path = OXLINT_DIR, timeout: float = 120
) -> tuple[list[Diagnostic], str | None]:
    """Findings in TypeScript and JavaScript files, or why the rules could not run."""
    config = oxlint_config(settings, plugin_dir)
    if not paths or not config["rules"]:
        return [], None
    if not (plugin_dir / "index.ts").is_file():
        return [], f"the Oxlint plugin is missing from {plugin_dir}"
    binary = oxlint_binary(root)
    if binary is None:
        return [], "oxlint is not installed in this project"
    findings: list[Diagnostic] = []
    with tempfile.TemporaryDirectory(prefix="poise-slop-") as directory:
        config_path = Path(directory) / "oxlint.json"
        config_path.write_text(json.dumps(config), encoding="utf-8")
        for start in range(0, len(paths), OXLINT_BATCH):
            batch = [str(path) for path in paths[start : start + OXLINT_BATCH]]
            command = [str(binary), "-c", str(config_path), "--disable-nested-config", "-f", "json", *batch]
            try:
                done = subprocess.run(
                    command, cwd=root, capture_output=True, text=True, errors="replace",
                    timeout=timeout, stdin=subprocess.DEVNULL,
                )
            except subprocess.TimeoutExpired:
                return findings, f"oxlint timed out after {timeout:g}s"
            except OSError as error:
                return findings, f"oxlint could not be started: {error}"
            try:
                # oxlint leaves files out that git ignores, and says so on a line before the report.
                report = json.loads(done.stdout[done.stdout.index("{") :])
                entries = report["diagnostics"]
            except (ValueError, KeyError, TypeError):
                said = (done.stderr or done.stdout).strip().splitlines()
                return findings, "oxlint failed: " + (" ".join(said[-3:]) if said else f"exit {done.returncode}")
            findings.extend(_diagnostics(entries, root))
    return sorted(findings, key=lambda item: (str(item.path), item.line, item.column, item.rule)), None


def _diagnostics(entries: object, root: Path) -> list[Diagnostic]:
    found: list[Diagnostic] = []
    for entry in entries if isinstance(entries, list) else []:
        code = OXLINT_CODE.match(str(entry.get("code") or "")) if isinstance(entry, dict) else None
        if code is None:
            continue  # a parser error or another plugin's rule: not ours to report
        labels = entry.get("labels") or [{}]
        span = labels[0].get("span", {}) if isinstance(labels[0], dict) else {}
        found.append(Diagnostic(
            rule=code.group(2),
            message=str(entry.get("message") or ""),
            line=int(span.get("line") or 1),
            column=int(span.get("column") or 1),
            path=root / str(entry.get("filename") or ""),
        ))
    return found


# ── What there is to switch on ───────────────────────────────────────────────

OXLINT_IMPORT = re.compile(r'import \{ (\w+Rule) \} from "\./(rules/[\w-]+\.ts)"')
OXLINT_NAMED = re.compile(r'^\s*"([a-z0-9-]+)":\s*(\w+Rule),', re.MULTILINE)
OXLINT_OPTION = re.compile(r"`((?:min|max|allow)[A-Z][A-Za-z]+)`")
OXLINT_STRING = re.compile(r'"((?:[^"\\]|\\.)*)"|\'((?:[^\'\\]|\\.)*)\'|`((?:[^`\\]|\\.)*)`')
OXLINT_ABOUT = re.compile(r"description:\s*((?:(?:\"(?:[^\"\\]|\\.)*\"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)\s*\+?\s*)+)", re.DOTALL)


def _oxlint_about(plugin_dir: Path, entry: str) -> dict[str, str]:
    """Rule name → its description, read from the rule files a plugin's entry file imports."""
    try:
        text = (plugin_dir / entry).read_text(encoding="utf-8")
    except OSError:
        return {}
    files = dict(OXLINT_IMPORT.findall(text))
    about: dict[str, str] = {}
    for name, rule in OXLINT_NAMED.findall(text):
        try:
            source = (plugin_dir / entry).parent.joinpath(files[rule]).read_text(encoding="utf-8")
        except (KeyError, OSError):
            about[name] = ""
            continue
        said = OXLINT_ABOUT.search(source)
        text = "".join(a or b or c for a, b, c in OXLINT_STRING.findall(said.group(1))) if said else ""
        # The plugin names its options in camelCase; poise.json spells them like Python's, and converts.
        about[name] = OXLINT_OPTION.sub(lambda option: "`" + re.sub(r"(?<!^)(?=[A-Z])", "_", option.group(1)).lower() + "`", text)
    return about


def catalog(plugin_dir: Path = OXLINT_DIR) -> list[dict[str, object]]:
    """Every language with its groups and their rules, each with a line on what it rejects."""
    python = [
        {"id": group, "about": ABOUT.get(group, ""),
         "rules": [{"name": rule.name, "about": " ".join(rule.description.split())} for rule in rules]}
        for group, rules in GROUPS.items()
    ]
    typescript = [
        {"id": group, "about": ABOUT.get(group, ""),
         "rules": [{"name": name, "about": about} for name, about in _oxlint_about(plugin_dir, entry).items()]}
        for group, (_, entry) in OXLINT_PLUGINS.items()
    ]
    return [
        {"id": language, "name": str(LANGUAGES[language]["name"]), "extensions": sorted(LANGUAGES[language]["extensions"]),
         "groups": groups}
        for language, groups in (("python", python), ("typescript", typescript))
    ]


def rule_names(language: str, plugin_dir: Path = OXLINT_DIR) -> dict[str, list[str]]:
    """Group → rule names, for one language."""
    if language == "python":
        return {group: [rule.name for rule in rules] for group, rules in GROUPS.items()}
    return oxlint_rule_names(plugin_dir) if language == "typescript" else {}


def everything(settings: Settings) -> Settings:
    """The same settings with every group on: what a count is taken with."""
    return Settings(
        python=Selection(tuple(group_names("python")), settings.python.ignore, settings.python.options),
        typescript=Selection(tuple(group_names("typescript")), settings.typescript.ignore, settings.typescript.options),
        tests=settings.tests,
    )


def language_of(path: Path) -> str:
    return next((language for language, known in LANGUAGES.items() if path.suffix in known["extensions"]), "")


def count_report(
    findings: Sequence[Diagnostic], files: int, settings: Settings, plugin_dir: Path = OXLINT_DIR
) -> str:
    """Findings per language, group and rule, most frequent first: what switching a group on would report."""
    lines = [f"slop-guard: {len(findings)} finding(s) in {files} file(s), with every group on."]
    for language, known in LANGUAGES.items():
        per_rule: dict[str, int] = {}
        for finding in findings:
            if finding.path is not None and language_of(finding.path) == language:
                per_rule[finding.rule] = per_rule.get(finding.rule, 0) + 1
        groups = rule_names(language, plugin_dir)
        if not any(groups.values()):
            lines.append(f"\n{known['name']}: not counted, its rules are not in this repository")
            continue
        lines.append(f"\n{known['name']}: {sum(per_rule.values())} finding(s)")
        for group, names in groups.items():
            state = "on " if group in settings.of(language).groups else "off"
            lines.append(f"  [{state}] {group}: {sum(per_rule.get(name, 0) for name in names)} finding(s), {len(names)} rule(s)")
            lines += [
                f"    {per_rule[name]:>5}  {name}"
                for name in sorted(names, key=lambda rule: -per_rule.get(rule, 0))
                if per_rule.get(name)
            ]
    return "\n".join(lines)


def rules_report(settings: Settings, plugin_dir: Path = OXLINT_DIR) -> str:
    """Every rule, by language and group."""
    lines: list[str] = []
    for language, known in LANGUAGES.items():
        groups = rule_names(language, plugin_dir)
        lines.append(f"{known['name']}" if any(groups.values()) else f"{known['name']}: its rules are not in this repository")
        for group, names in groups.items() if any(groups.values()) else ():
            state = "on " if group in settings.of(language).groups else "off"
            lines.append(f"  [{state}] {group}: {', '.join(names)}")
    return "\n".join(lines)
