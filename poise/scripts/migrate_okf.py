#!/usr/bin/env python3
"""
Migrate a repo's docs/ to an OKF v0.3 bundle: from the pre-OKF poise format, or
from the v0.2 that poise 1.1 to 2.2 wrote.

Runs from the poise skill against a target repo; it is an upgrade tool, so it is not copied into generated repos. It uses the target repo's own
scripts/_okf.py and scripts/check_okf.py: refresh those first (`poise.py upgrade`).

Dry run by default: prints a unified diff and touches nothing. --apply writes.
Idempotent: a second --apply is a no-op.

What it does:
  - adds frontmatter to every concept (type inferred from its path, title from
    the H1, description from the first prose line)
  - moves leading **Status** / **Created** / **Completed** / **Affects** /
    **Date** lines into frontmatter; the rest of the body is kept byte-for-byte
  - renames README.md → index.md under exec-plans/, product-specs/,
    references/ (git mv when tracked) and keeps their prose as the intro
  - creates docs/index.md (okf_version) and docs/exec-plans/log.md
  - moves a decision's `decision_status` into OKF's `status`, and names what
    replaced it in `superseded_by` when the text links to it. Only these lines
    of the frontmatter change
  - sets okf_version in docs/index.md
  - regenerates index.md listings, then prints the conformance report

Migrated content is marked `generated.by: process:poise-migrate` with no
`verified` entry — it reads as unverified until a person reviews it.

Usage:
    python3 migrate_okf.py --repo PATH          # dry run
    python3 migrate_okf.py --repo PATH --apply  # write changes
"""
from __future__ import annotations

import difflib
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


def _repo() -> Path:
    args = sys.argv[1:]
    return Path(args[args.index("--repo") + 1] if "--repo" in args else ".").resolve()


REPO = _repo()
if not (REPO / "scripts" / "_okf.py").is_file():
    sys.exit(f"migrate_okf: {REPO}/scripts/_okf.py not found. Run `poise.py upgrade --repo {REPO}` first.")
os.environ["CLAUDE_PROJECT_DIR"] = str(REPO)
sys.path.insert(0, str(REPO / "scripts"))
import _okf  # noqa: E402
import check_okf  # noqa: E402

INDEX_DIRS = ("exec-plans", "product-specs", "references")
OLD_SPEC = "[OKF v0.2](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md)"
NEW_SPEC = "[OKF v0.3](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md)"


def _rel(path: Path) -> str:
    try:
        return str(path.resolve().relative_to(_okf.project_dir().resolve()))
    except ValueError:
        return str(path)


def _created_at(path: Path) -> str:
    stamp = _okf.git_created_at(path)
    if stamp:
        return stamp
    mtime = datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc)
    return mtime.strftime("%Y-%m-%dT%H:%M:%SZ")


def _with_status(path: Path, old: str, meta: dict, body: str) -> str | None:
    """The file with `decision_status` moved into `status`. None: the value is not one poise wrote."""
    said = str(meta["decision_status"]).strip().lower()
    status = _okf.DECISION_STATUS.get(said)
    if status is None:
        return None
    if meta.get("status") == "deprecated":
        status = "deprecated"
    lines = [f"status: {status}\n"]
    target = _okf.successor_in(body)
    if status == "deprecated" and not meta.get("superseded_by") and target and _okf.resolve(path, target).is_file():
        lines.append(f"superseded_by: {target}\n")
    head = old[:len(old) - len(body)].splitlines(keepends=True)
    at = next(n for n, line in enumerate(head) if re.match(r"decision_status\s*:", line))
    kept = [line for line in head[:at] if not re.match(r"status\s*:", line)]
    return "".join([*kept, *lines, *(line for line in head[at + 1:] if not re.match(r"status\s*:", line))]) + body


def plan_index(docs: Path) -> tuple[str, str] | None:
    """(old, new) of docs/index.md when it still names the older version."""
    path = docs / "index.md"
    if not path.is_file():
        return None
    old = path.read_text(errors="ignore")
    new = re.sub(r"\A(---\n(?:(?!---).*\n)*?okf_version:\s*)[\"']?0\.[12][\"']?[ \t]*$", rf'\g<1>"{_okf.OKF_VERSION}"', old, count=1, flags=re.MULTILINE)
    new = new.replace(OLD_SPEC, NEW_SPEC)
    return (old, new) if new != old else None


def plan_concepts(docs: Path) -> tuple[list[tuple[Path, str, str]], list[str]]:
    """[(path, old, new)] for concepts needing frontmatter, plus skip notes."""
    changes: list[tuple[Path, str, str]] = []
    notes: list[str] = []
    for path in _okf.iter_concepts(docs):
        if path.name == "README.md" and path.parent.name in INDEX_DIRS:
            continue  # handled by plan_renames
        old = path.read_text(errors="ignore")
        try:
            meta, body = _okf.split(old)
        except ValueError as error:
            notes.append(f"SKIP: {_rel(path)} — unparseable frontmatter ({error}). "
                         "REMEDIATION: fix the YAML by hand, then rerun.")
            continue
        if meta is not None:
            if not str(meta.get("type", "")).strip():
                notes.append(f"SKIP: {_rel(path)} — has frontmatter but no `type`. "
                             "REMEDIATION: add `type:` by hand.")
            elif meta.get("decision_status"):
                new = _with_status(path, old, meta, body)
                if new is None:
                    notes.append(f"SKIP: {_rel(path)} — decision_status is {meta['decision_status']!r}. "
                                 "REMEDIATION: say it with `status` (draft, stable or deprecated) and remove the key.")
                else:
                    changes.append((path, old, new))
            continue
        rel = path.relative_to(docs).as_posix()
        if _okf.infer_type(rel) is None:
            notes.append(f"UNCLASSIFIED: {_rel(path)} — no type for this path. "
                         "REMEDIATION: add frontmatter with a `type:` that "
                         "describes it, or move it under a known docs/ folder.")
            continue
        new_meta, body = _okf.from_legacy(old, rel)
        if not new_meta["generated"]["at"]:
            new_meta["generated"]["at"] = _created_at(path)
        changes.append((path, old, _okf.join(new_meta, body)))
    return changes, notes


def plan_renames(docs: Path) -> tuple[list[tuple[Path, Path, str]], list[str]]:
    """[(readme, index, new_text)] for README.md → index.md conversions."""
    renames: list[tuple[Path, Path, str]] = []
    notes: list[str] = []
    for name in INDEX_DIRS:
        readme, index = docs / name / "README.md", docs / name / "index.md"
        if not readme.exists():
            continue
        if index.exists():
            notes.append(f"SKIP: {_rel(readme)} — {_rel(index)} already exists. "
                         "REMEDIATION: merge README.md into index.md above the "
                         f"'{_okf.LISTING_MARKER}' line and delete README.md.")
            continue
        text = readme.read_text(errors="ignore").rstrip() + "\n\n"
        renames.append((readme, index, text + _okf.LISTING_MARKER + "\n"))
    return renames, notes


def completed_log(docs: Path) -> str | None:
    log = docs / "exec-plans" / "log.md"
    completed = docs / "exec-plans" / "completed"
    if log.exists() or not completed.exists():
        return None
    by_date: dict[str, list[str]] = {}
    for path in sorted(completed.glob("*.md")):
        text = path.read_text(errors="ignore")
        meta, body = _okf.from_legacy(text, f"exec-plans/completed/{path.name}")
        try:
            existing, _ = _okf.split(text)
        except ValueError:
            existing = None
        meta = existing or meta
        stamp = str(meta.get("completed_at") or meta.get("generated", {}).get("at") or "")
        day = stamp[:10] if stamp else "undated"
        title = meta.get("title") or path.stem
        by_date.setdefault(day, []).append(f"- **Completion**: [{title}](completed/{path.name})")
    if not by_date:
        return None
    out = ["# Exec plan log", ""]
    for day in sorted((d for d in by_date if d != "undated"), reverse=True):
        out += [f"## {day}", *by_date[day], ""]
    if "undated" in by_date:
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        out += [f"## {today}", "- **Creation**: log started by migration; these plans had no completion date:",
                *by_date["undated"], ""]
    return "\n".join(out)


def _diff(path: Path, old: str, new: str, new_path: Path | None = None) -> str:
    return "".join(difflib.unified_diff(
        old.splitlines(keepends=True), new.splitlines(keepends=True),
        fromfile=f"a/{_rel(path)}", tofile=f"b/{_rel(new_path or path)}"))


def _git_mv(src: Path, dst: Path) -> None:
    tracked = subprocess.run(["git", "ls-files", "--error-unmatch", str(src)],
                             cwd=_okf.project_dir(), capture_output=True).returncode == 0
    if tracked and subprocess.run(["git", "mv", str(src), str(dst)],
                                  cwd=_okf.project_dir(), capture_output=True).returncode == 0:
        return
    src.rename(dst)


def main() -> int:
    apply = "--apply" in sys.argv
    docs = _okf.docs_dir()
    if not docs.exists():
        print("migrate_okf: no docs/ directory — nothing to migrate.")
        return 0

    changes, notes = plan_concepts(docs)
    renames, rename_notes = plan_renames(docs)
    notes += rename_notes
    log_text = completed_log(docs)
    root_index = docs / "index.md"

    version = plan_index(docs)

    for path, old, new in changes:
        print(_diff(path, old, new), end="")
    if version:
        print(_diff(root_index, *version), end="")
    for readme, index, text in renames:
        print(_diff(readme, readme.read_text(errors="ignore"), text, index), end="")
    if log_text:
        print(f"+++ new file docs/exec-plans/log.md ({log_text.count('**Completion**')} entries)")
    if not root_index.exists():
        print("+++ new file docs/index.md (okf_version 0.3)")
    for note in notes:
        print(note)

    pending = bool(changes or version or renames or log_text or not root_index.exists())
    if not apply:
        if pending:
            print("\nDry run — nothing written. Rerun with --apply to migrate.")
        else:
            print("migrate_okf: docs/ is already in OKF format.")
        return 0

    for path, _, new in changes:
        path.write_text(new)
    if version:
        root_index.write_text(version[1])
    for readme, index, text in renames:
        _git_mv(readme, index)
        index.write_text(text)
    if log_text:
        (docs / "exec-plans" / "log.md").write_text(log_text)
    for path in check_okf.write_indexes(docs):
        print(f"wrote {_rel(path)}")
    print(f"\nMigrated {len(changes)} concept(s), {len(renames)} index file(s).\n")
    findings = check_okf.conformance_findings(docs) + check_okf.index_findings(docs)
    for finding in findings:
        print(finding)
    if not findings:
        print("OKF: docs/ bundle is conformant.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
