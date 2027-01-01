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
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote

REPO = Path(sys.argv[1])
sys.path[0] = str(REPO / "scripts")  # the harness's modules, not this package's

import _config  # noqa: E402
import _okf  # noqa: E402
import _plans  # noqa: E402

LINK = re.compile(r"(?<!!)\[[^\]]*\]\(\s*<?([^)\s>]+)")
MENTION = re.compile(r"(?<![\w/.-])docs/[\w./-]+\.md\b")
# `path`, `path`: note. The way a plan's Changes list names files, as _review.py reads it too.
NAMED = re.compile(r"((?:`[^`\s]+`(?:\s*,\s*and\s+|\s*,\s*|\s+and\s+)?)+)\s*(?:[:\u2014\u2013-]\s*)?(.*)")
PATH = re.compile(r"(?!/|.*\.\.)[\w@.+*/\[\]{}-]+")
SCHEME = re.compile(r"^[a-z][a-z0-9+.-]*:", re.IGNORECASE)
KNOWN = {"type", "title", "description", "tags", "status", "decision_status", "superseded_by", "resource", "affects", "generated",
         "verified", "stale_after", "completed_at", "review", "sources"}
# A repository may have a harness from before OKF 0.3, where a decision said its state in `decision_status`
# and named its successor only in the text. So both are read here, and not asked of its _okf.py.
OLD_STATUS = {"proposed": "draft", "draft": "draft", "accepted": "stable", "rejected": "deprecated", "superseded": "deprecated", "deprecated": "deprecated"}
SUCCESSOR = re.compile(r"^[>\s*_]*(?:superseded|replaced) by:?[\s*_]+\[[^\]]*\]\(<?([^)#\s>]+\.md)", re.IGNORECASE | re.MULTILINE)


def text_of(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def texts(value: object) -> list[str]:
    return [str(item) for item in value if str(item).strip()] if isinstance(value, list) else [value] if text_of(value) else []


def rel(path: Path) -> str:
    return path.relative_to(REPO).as_posix()


# ── docs/ ────────────────────────────────────────────────────────────────────

def history() -> tuple[dict[str, dict], list[dict]]:
    """The last commit of every document, and the commits that touched one, newest first."""
    try:
        log = subprocess.run(
            ["git", "-c", "core.quotepath=off", "log", "-n", "400", "--relative", "--name-only", "--full-diff",
             "--format=%x01%h%x02%aI%x02%an%x02%s", "--", "docs", "AGENTS.md", "poise.json"],
            cwd=REPO, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20).stdout
    except (OSError, subprocess.SubprocessError):
        return {}, []
    last: dict[str, dict] = {}
    commits = []
    for entry in log.split("\x01")[1:]:
        head, _, files = entry.partition("\n")
        commit = dict(zip(("id", "at", "by", "subject"), head.split("\x02")))
        named = [line for line in files.splitlines() if line]
        commit["count"] = len(named)
        commit["files"] = [name for name in named if name.startswith("docs/") or name in ("AGENTS.md", "poise.json")]
        for name in commit["files"]:
            last.setdefault(name, {key: commit[key] for key in ("at", "by", "subject")})
        commits.append(commit)
    return last, commits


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


def standing(meta: dict) -> str:
    """draft, stable or deprecated. Anything else is what the file says: no reader knows if that is current."""
    status, old = text_of(meta.get("status")), OLD_STATUS.get(text_of(meta.get("decision_status")).lower(), "")
    return "deprecated" if "deprecated" in (status, old) else old or status or "stable"


def overdue(meta: dict) -> bool:
    """A date that cannot be read does not count as in the future."""
    given = text_of(meta.get("stale_after"))
    return bool(given) and (_okf.is_stale(meta) or _okf.parse_time(given) is None)


def successor(path: Path, meta: dict, body: str) -> str:
    """The document that replaces a deprecated one, or "" when it names none in docs/."""
    said = SUCCESSOR.search(body)
    target = text_of(meta.get("superseded_by")) or (said.group(1) if said else "")
    if standing(meta) != "deprecated" or not target or SCHEME.match(target):
        return ""
    docs, name = _okf.docs_dir().resolve(), unquote(target.split("#", 1)[0])
    # Before OKF 0.3 a path without a leading / could also start at docs/.
    for base in (docs,) if name.startswith("/") else (path.parent, docs):
        found = (base / name.lstrip("/")).resolve()
        if found.is_file() and found.is_relative_to(docs) and found != path.resolve():
            return rel(found)
    return ""


def sources(meta: dict) -> list[dict]:
    given = meta.get("sources")
    found = [{"resource": item} if isinstance(item, str) else item for item in (given if isinstance(given, list) else [given])]
    return [{key: text_of(item.get(key)) for key in ("resource", "title", "author", "last_modified")}
            for item in found if isinstance(item, dict) and text_of(item.get("resource"))]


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
        "standing": standing(meta), "decision_status": text_of(meta.get("decision_status")), "superseded_by": successor(path, meta, body),
        "resource": text_of(meta.get("resource")),
        "generated": {"by": text_of(generated.get("by")), "at": text_of(generated.get("at"))},
        "sources": sources(meta), "stale_after": text_of(meta.get("stale_after")), "stale": overdue(meta),
        "completed_at": text_of(meta.get("completed_at")),
        "extra": {key: value for key, value in meta.items() if key not in KNOWN},
        "problem": problem, "changed": last.get(name), "links": links(path, body), "body": body,
    }


# ── docs/exec-plans/ ─────────────────────────────────────────────────────────

def steps(body: str) -> list[dict]:
    return [{"done": bool(done), "text": (done or open_).group(1).strip()} for line in body.splitlines()
            for done, open_ in [(_plans.CHECKED_RE.match(line), _plans.UNCHECKED_RE.match(line))] if done or open_]


def home_of(path: Path) -> str | None:
    """The layer, or the module any layer may use, that a file belongs to."""
    import _source
    import check_architecture as arch
    return arch.layer_of(path) or next((part for part in _source.rel(path).parts if part in arch.CROSS_CUTTING), None)


def planned(body: str, active: bool) -> dict:
    """The files of the Changes list. `whole`: the list says nothing that is not in `files`."""
    items: list[str] = []
    whole = True
    for line in _plans.sections(body).get("changes", "").splitlines():
        bullet = re.match(r"[-*]\s+(.*)", line)
        if bullet:
            items.append(bullet.group(1))
        elif line.strip():
            inside = line[0] in " \t" and items and not re.match(r"\s*([-*]|\d+\.)\s", line)
            whole = whole and bool(inside)
            if inside:
                items[-1] += f" {line.strip()}"
    files = []
    for item in items:
        found = NAMED.match(item)
        paths = re.findall(r"`([^`]+)`", found.group(1)) if found else []
        if not paths or not all(PATH.fullmatch(path) for path in paths):
            whole = False
            continue
        note = found.group(2).strip()
        said = re.match(r"\W*(?:an?\s+)?(new|removed?|deleted?)\b", note, re.IGNORECASE)
        for path in paths:
            # What the plan says counts. Otherwise a file that an open plan names and nobody has written yet is new.
            state = ("new" if said.group(1).lower() == "new" else "removed") if said else \
                "new" if active and not (REPO / path).exists() else "changed"
            files.append({"path": path, "state": state, "note": note, "home": home_of(REPO / path)})
    return {"files": files, "whole": whole}


def rounds(slug: str, state: dict) -> list[dict]:
    """Every revision that was sent for review, with what the reviewer said. Only on the machine it happened on."""
    import _review
    out = []
    for number in range(1, int(state.get("revision") or 0) + 1):
        try:
            sent = (_review.review_dir(slug) / f"r{number}.md").stat().st_mtime
        except OSError:
            continue
        last = number == state["revision"]
        said = getattr(_review, "_feedback_on", lambda *_: [])(slug, number) + (state.get("feedback") or [] if last else [])
        out.append({"revision": number, "at": state.get("submitted_at") if last else datetime.fromtimestamp(sent, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "status": state.get("status") if last else "", "decided_at": state.get("decided_at") if last else "",
                    "comments": [{"quote": text_of(item.get("quote")), "comment": text_of(item.get("comment"))} for item in said]})
    # In a copied folder every file is as old as the copy. A round still comes before the next one.
    for earlier, later in reversed(list(zip(out, out[1:]))):
        earlier["at"] = min(earlier["at"], later["at"] or earlier["at"])
    return out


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


def brief(path: Path, active: bool) -> dict:
    """Enough of a plan to say whose turn it is."""
    meta, body = _okf.read(path)
    return {"slug": path.stem, "path": rel(path), "title": text_of((meta or {}).get("title")) or _okf.first_title(body) or path.stem,
            "active": active, "state": _plans.plan_state(path) if active else "completed", "completed_at": text_of((meta or {}).get("completed_at")),
            "age_days": _plans.age_days(path) if active else 0, "steps": steps(body), "review": review_of(path)}


def completed() -> list[Path]:
    return [path for path in sorted((REPO / "docs" / "exec-plans" / "completed").glob("*.md")) if path.name not in _okf.RESERVED]


def counts() -> dict:
    """How many specs and decisions are current, and how many documents need a look, as the pages count them."""
    out = {"specs": 0, "decisions": 0, "check": 0}
    docs = _okf.docs_dir()
    for path in _okf.iter_markdown(docs):
        name = path.relative_to(docs).as_posix()
        if path.name in _okf.RESERVED or path.name == "template.md" or name.startswith("exec-plans/"):
            continue
        try:
            meta = _okf.split(path.read_text(errors="replace"))[0] or {}
        except ValueError:
            meta = {}
        kind, state = text_of(meta.get("type")) or _okf.infer_type(name), standing(meta)
        if kind == "Exec Plan" or state == "deprecated":
            continue
        out["specs"] += kind == "Product Spec"
        out["decisions"] += kind == "Decision"
        out["check"] += overdue(meta) or (kind == "Decision" and state == "draft")
    return out


def summary(given: dict) -> dict:
    """What the lists over several worktrees say: the name, the open plans, and the finished ones
    that are asked for by name, or else the latest."""
    config, wanted = _config.load(), given.get("finished")
    finished = [brief(path, False) for path in completed() if wanted is None or path.stem in wanted]
    finished.sort(key=lambda plan: plan["completed_at"], reverse=True)
    return {"name": text_of(config.get("repo_name")), "description": text_of(config.get("description")), "documents": counts(),
            "plans": [brief(path, True) for path in _plans.iter_active_plans()], "finished": finished if wanted is not None else finished[:8]}


def plan(path: Path, active: bool, commits: list[dict]) -> dict:
    meta, body = _okf.read(path)
    said = brief(path, active)
    if said["review"]:
        import _review
        said["review"]["rounds"] = rounds(path.stem, _review.load(path.stem))
    approved = (meta or {}).get("review")
    approved = approved if isinstance(approved, dict) and approved.get("status") == "approved" else {}
    names = {f"docs/exec-plans/{folder}/{path.name}" for folder in ("active", "completed")}
    return {**said, "open_questions": _plans.open_questions(body), "missing": _plans.missing_sections(body) if active else [],
            "changes": planned(body, active),
            "approved": {"by": text_of(approved.get("by")), "at": text_of(approved.get("at")), "revision": approved.get("revision")} if approved else None,
            "commits": [{key: value for key, value in commit.items() if key != "files"} for commit in commits if names & set(commit["files"])]}


def repository() -> dict:
    """Everything but the checks: config, documents, plans and recent changes."""
    last, commits = history()
    paths = _okf.iter_markdown(_okf.docs_dir())
    if (REPO / "AGENTS.md").is_file():
        paths.insert(0, REPO / "AGENTS.md")
    return {
        "config": _config.load(), "config_problem": _config.problem() or "", "required_sections": _plans.REQUIRED_SECTIONS,
        "documents": [document(path, last) for path in paths],
        "plans": [plan(path, True, commits) for path in _plans.iter_active_plans()]
                 + [plan(path, False, commits) for path in completed()],
        "commits": commits[:12],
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


def slop_guard() -> dict:
    """What slop-guard finds with the groups switched on, as `make check-slop` does."""
    found = {"on": False, "groups": [], "files": 0, "violations": [], "notes": []}
    try:
        import check_slop
    except ImportError:  # a harness from before slop-guard
        return found
    if not check_slop.ON:
        return found
    found.update(on=True, groups=[str(group) for group in check_slop.GIVEN.get("groups") or []])
    if check_slop.runner is None:
        found["notes"] = ["Its rules are not in scripts/slop_guard/ yet. Say “upgrade harness” to your agent."]
        return found
    files = check_slop.source_files()
    findings, blocked, skipped = check_slop.findings(files, check_slop.SETTINGS)
    said = lambda note: note.splitlines()[0].removeprefix("POISE: ")  # noqa: E731
    found.update(files=len(files), violations=[_named(violation(check_slop.render(item))) for item in findings],
                 notes=[said(note) for note in [*blocked, *skipped]])
    return found


def _named(item: dict) -> dict:
    """The rule's name set as code, so the page does not take it for the start of a sentence."""
    return {**item, "text": re.sub(r"^([a-z0-9-]+): ", r"`\1`: ", item["text"])}


def quality() -> dict:
    """Runs the checks and the doc sweep, as `make check` and `make gc` do."""
    import _source
    import check_architecture as arch
    import check_style as style
    import gc_static
    order, cross = arch.LAYERS, arch.CROSS_CUTTING
    boundary, edges, counts = [], {}, {}
    files = arch.source_files()
    for path in files:
        boundary += map(violation, arch.check_file(path))
        home = home_of(path)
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
        "slop": slop_guard(),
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


# ── review ───────────────────────────────────────────────────────────────────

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


def main() -> None:
    command, given = sys.argv[2], json.loads(sys.stdin.read() or "{}")
    out, sys.stdout = sys.stdout, sys.stderr  # nothing but the answer may reach stdout
    simple = {"repository": repository, "quality": quality}
    answer = simple[command]() if command in simple else summary(given) if command == "summary" else review(command, given)
    json.dump(answer, out, ensure_ascii=False)


if __name__ == "__main__":
    main()
