"""One question to a repository's harness: worker.py <repo> <command>, JSON in and out.

Started by harness.py and never imported. Everything that says what a plan, a
finding or an approval is comes from the repository's own scripts/; this file
only collects it. It writes nothing, except through _review.py.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote

REPO = Path(sys.argv[1])
sys.path[0] = str(REPO / "scripts")  # the harness's modules, not this package's

import _config  # noqa: E402
import _okf  # noqa: E402
import _plans  # noqa: E402

LINK = re.compile(r"(?<!!)\[[^\]]*\]\(\s*<?([^)\s>]+)")
MENTION = re.compile(r"(?<![\w/.-])docs/[\w./-]+\.md\b")
SCHEME = re.compile(r"^[a-z][a-z0-9+.-]*:", re.IGNORECASE)
KNOWN = {"type", "title", "description", "tags", "status", "decision_status", "resource", "affects", "generated",
         "verified", "stale_after", "completed_at", "review"}


def text_of(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def texts(value: object) -> list[str]:
    return [str(item) for item in value if str(item).strip()] if isinstance(value, list) else [value] if text_of(value) else []


def rel(path: Path) -> str:
    return path.relative_to(REPO).as_posix()


# ── docs/ ────────────────────────────────────────────────────────────────────

def history() -> tuple[dict[str, dict], list[dict]]:
    """The last commit of every document, and the commits themselves."""
    try:
        log = subprocess.run(
            ["git", "-c", "core.quotepath=off", "log", "-n", "400", "--relative", "--name-only",
             "--format=%x01%h%x02%aI%x02%an%x02%s", "--", "docs", "AGENTS.md", "poise.json"],
            cwd=REPO, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20).stdout
    except (OSError, subprocess.SubprocessError):
        return {}, []
    last: dict[str, dict] = {}
    commits = []
    for entry in log.split("\x01")[1:]:
        head, _, files = entry.partition("\n")
        commit = dict(zip(("id", "at", "by", "subject"), head.split("\x02")))
        commit["files"] = [line for line in files.splitlines() if line]
        for name in commit["files"]:
            last.setdefault(name, {key: commit[key] for key in ("at", "by", "subject")})
        commits.append(commit)
    return last, commits[:12]


def links(path: Path, body: str) -> list[dict]:
    """Every document this one points to, by link or by naming its path."""
    import gc_static
    prose = gc_static.FENCED_CODE.sub("", body)
    found: dict[str, bool] = {}
    for target in LINK.findall(gc_static.INLINE_CODE.sub("", prose)):
        target = unquote(target.split("#", 1)[0])
        if not target or SCHEME.match(target):
            continue
        base = _okf.docs_dir() if target.startswith("/") else path.parent
        resolved = (base / target.lstrip("/")).resolve()
        try:
            found[resolved.relative_to(REPO).as_posix()] = resolved.exists()
        except ValueError:
            continue
    for target in MENTION.findall(prose):
        if (REPO / target).is_file():
            found[target] = True
    found.pop(rel(path), None)
    return [{"path": target, "exists": exists} for target, exists in found.items()]


def document(path: Path, last: dict[str, dict]) -> dict:
    raw = path.read_text(errors="replace")
    problem = ""
    try:
        meta, body = _okf.split(raw)
    except ValueError as error:
        meta, body, problem = None, raw, str(error)
    meta = meta or {}
    name = rel(path)
    generated = meta.get("generated") if isinstance(meta.get("generated"), dict) else {}
    in_docs = name.startswith("docs/")
    return {
        "path": name,
        "kind": "entry" if not in_docs else "index" if path.name in _okf.RESERVED else "template" if path.name == "template.md" else "concept",
        "type": text_of(meta.get("type")) or (_okf.infer_type(name[5:]) if in_docs else "") or "",
        "title": text_of(meta.get("title")) or _okf.first_title(body) or path.stem,
        "description": text_of(meta.get("description")),
        "tags": texts(meta.get("tags")), "affects": texts(meta.get("affects")),
        "status": text_of(meta.get("status")), "decision_status": text_of(meta.get("decision_status")),
        "resource": text_of(meta.get("resource")),
        "generated": {"by": text_of(generated.get("by")), "at": text_of(generated.get("at"))},
        "verified": [{"by": text_of(event.get("by")), "at": text_of(event.get("at"))} for event in _okf.verified_events(meta)],
        "trust": _okf.trust_tier(meta), "stale_after": text_of(meta.get("stale_after")), "stale": _okf.is_stale(meta),
        "completed_at": text_of(meta.get("completed_at")),
        "extra": {key: value for key, value in meta.items() if key not in KNOWN},
        "problem": problem, "changed": last.get(name), "links": links(path, body), "body": body,
    }


# ── docs/exec-plans/ ─────────────────────────────────────────────────────────

def steps(body: str) -> list[dict]:
    return [{"done": bool(done), "text": (done or open_).group(1).strip()} for line in body.splitlines()
            for done, open_ in [(_plans.CHECKED_RE.match(line), _plans.UNCHECKED_RE.match(line))] if done or open_]


def review_of(path: Path) -> dict | None:
    """Where the plan stands in the browser review, or None while that is off."""
    if not getattr(_plans, "review_enabled", bool)():
        return None
    import _review
    state = _review.load(path.stem)
    try:
        current = state.get("digest") == _review.digest(path.read_text(errors="ignore"))
    except _review.Invalid:
        current = False
    return {"approval": _review.approval(path), "status": state.get("status", ""), "current": current,
            "revision": state.get("revision", 0), "submitted_at": state.get("submitted_at", "")}


def plan(path: Path, active: bool) -> dict:
    _, body = _okf.read(path)
    return {"slug": path.stem, "path": rel(path), "active": active, "state": _plans.plan_state(path) if active else "completed",
            "age_days": _plans.age_days(path) if active else 0, "steps": steps(body),
            "open_questions": _plans.open_questions(body), "missing": _plans.missing_sections(body) if active else [],
            "review": review_of(path) if active else None}


def repository() -> dict:
    """Everything but the checks: config, documents, plans and recent changes."""
    last, commits = history()
    paths = _okf.iter_markdown(_okf.docs_dir())
    if (REPO / "AGENTS.md").is_file():
        paths.insert(0, REPO / "AGENTS.md")
    completed = REPO / "docs" / "exec-plans" / "completed"
    return {
        "config": _config.load(), "config_problem": _config.problem() or "", "required_sections": _plans.REQUIRED_SECTIONS,
        "documents": [document(path, last) for path in paths],
        "plans": [plan(path, True) for path in _plans.iter_active_plans()]
                 + [plan(path, False) for path in sorted(completed.glob("*.md")) if path.name not in _okf.RESERVED],
        "commits": commits,
    }


# ── the checks ───────────────────────────────────────────────────────────────

def violation(text: str) -> dict:
    """`KIND VIOLATION path:line`, lines that explain, `REMEDIATION: …` → its parts."""
    head, *rest = text.strip().splitlines()
    where, _, line = head.split("VIOLATION ", 1)[-1].rpartition(":")
    said, _, fix = "\n".join(part.strip() for part in rest).partition("REMEDIATION:")
    return {"path": where, "line": int(line) if line.isdigit() else 0, "text": said.strip(), "fix": " ".join(fix.split())}


def finding(text: str) -> dict:
    """`CODE: path — what is wrong. REMEDIATION: …` → its parts."""
    code, _, rest = text.partition(": ")
    said, _, fix = rest.partition("REMEDIATION:")
    where = re.match(r"(docs/\S+?\.md)\b", said)
    return {"code": code, "path": where.group(1) if where else "", "fix": fix.strip(),
            "text": re.sub(r"^[\s.:\u2014\u2192-]+", "", said[where.end():] if where else said).strip()}


def quality() -> dict:
    """Runs both checks and the doc sweep, as `make check` and `make gc` do."""
    import _source
    import check_architecture as arch
    import check_style as style
    import gc_static
    order, cross = arch.LAYERS, arch.CROSS_CUTTING
    boundary, edges, counts = [], {}, {}
    files = arch.source_files()
    for path in files:
        boundary += map(violation, arch.check_file(path))
        home = arch.layer_of(path) or next((part for part in _source.rel(path).parts if part in cross), None)
        if home is None:
            continue
        counts[home] = counts.get(home, 0) + 1
        for imp in _source.imports(path):
            module = arch.imported_module(imp)
            if module and module != home:
                edges[home, module] = edges.get((home, module), 0) + 1
    styled, sizes = [], []
    for path in style.source_files():
        styled += map(violation, style.check_file(path))
        sizes.append({"path": _source.rel(path).as_posix(), "lines": sum(1 for _ in path.open("rb"))})
    return {
        "layers": [{"name": name, "files": counts.get(name, 0)} for name in order],
        "cross_cutting": [{"name": name, "files": counts.get(name, 0)} for name in sorted(cross)],
        "imports": [{"from": a, "to": b, "count": n, "allowed": not (a in order and b in order and order.index(b) > order.index(a))}
                    for (a, b), n in sorted(edges.items())],
        "boundaries": {"files": len(files), "violations": boundary, "unread": arch.unread_extensions()},
        "style": {"files": len(sizes), "violations": styled, "max_file_lines": style.MAX_FILE_LINES},
        "largest": sorted(sizes, key=lambda item: -item["lines"])[:8],
        "docs": [{"title": re.sub(r"\s*\(.*\)$", "", title), "findings": [finding(text) for text in found]}
                 for title, found in gc_static.all_sections()],
    }


# ── review and the door ──────────────────────────────────────────────────────

def review(command: str, given: dict) -> dict:
    if not getattr(_plans, "review_enabled", bool)():
        return {"error": "Plan review is off. Switch it on in Settings, then say “upgrade harness” to your agent.", "status": 400}
    import _review
    slug = given["slug"]
    try:
        if command == "review-view":
            if not _review.load(slug):
                return {"error": "This plan has not been submitted for review.", "status": 404}
            return _review.view(slug, given.get("revision") or 0)
        if command == "review-submit":
            state = _review.submit(_review.plan_path(slug))
            return {"status": state["status"]}
        said = (given["digest"], given.get("comments"), given.get("general"))
        if command == "review-draft":
            _review.draft(slug, *said)
            return {"saved": True}
        state = _review.decide(slug, said[0], given["decision"], *said[1:])
        return {"status": state["status"], "version": state["version"]}
    except _review.Conflict as error:
        return {"error": str(error), "status": 409}
    except (_review.Invalid, ValueError, KeyError, TypeError, OSError) as error:
        return {"error": str(error), "status": 400}


def markers() -> dict:
    import require_plan
    return {"markers": list(getattr(require_plan, "AGENT_MARKERS", ()))}


def main() -> None:
    command, given = sys.argv[2], json.loads(sys.stdin.read() or "{}")
    out, sys.stdout = sys.stdout, sys.stderr  # nothing but the answer may reach stdout
    simple = {"repository": repository, "quality": quality, "markers": markers}
    answer = simple[command]() if command in simple else review(command, given)
    json.dump(answer, out, ensure_ascii=False)


if __name__ == "__main__":
    main()
