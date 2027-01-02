"""The repositories on the dashboard, and the worktrees of each.

A project is a directory the person opened or added. Its worktrees come from
git, so one that is created anywhere on this machine shows up by itself. Nothing
else is looked for: the dashboard runs the scripts of what it shows.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path

from . import harness

PLANS = "docs/exec-plans"
LOOK_AGAIN = 3  # seconds until git is asked for the worktrees again


class Refused(Exception):
    """The list cannot be changed like this. `status` is the HTTP status that fits."""

    status = 400


def register() -> Path:
    """Where the list of projects is kept, for this person on this machine."""
    base = os.environ.get("XDG_CONFIG_HOME") or (os.environ.get("APPDATA") if os.name == "nt" else None) or Path.home() / ".config"
    return Path(base) / "poise" / "projects.json"


def git(path: Path, *args: str) -> str | None:
    """What git says, or None when it cannot answer."""
    try:
        done = subprocess.run(["git", "-c", "core.quotepath=off", *args], cwd=path, env=harness.environment(),
                              capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout if done.returncode == 0 else None


def worktrees(path: Path) -> tuple[Path, list[dict]]:
    """The directory to remember for the project at `path`, and its checkouts, the main one first.

    `path` may be below the top of its repository: then that part of every worktree is meant.
    """
    alone = [{"path": path, "branch": "", "head": ""}]
    listing = git(path, "worktree", "list", "--porcelain")
    if listing is None:
        return path, alone
    top = (git(path, "rev-parse", "--show-toplevel") or "").strip()
    below = path.relative_to(Path(top).resolve()) if top and path.is_relative_to(Path(top).resolve()) else Path()
    found, home = [], None
    for block in listing.strip().split("\n\n"):
        said = {key: value for key, _, value in (line.partition(" ") for line in block.splitlines())}
        where = (Path(said.get("worktree", "")) / below).resolve()
        home = home or where
        if "bare" not in said and "prunable" not in said and where.is_dir():
            found.append({"path": where, "branch": said.get("branch", "").removeprefix("refs/heads/"), "head": said.get("HEAD", "")})
    if path not in [item["path"] for item in found] and top:
        # In a submodule git names its own directory instead of the checkout.
        head = (git(path, "rev-parse", "HEAD") or "").strip()
        return path, [{"path": path, "branch": (git(path, "branch", "--show-current") or "").strip(), "head": head}, *found[1:]]
    return home if home and home.is_dir() else path, found or alone


class Checkout:
    """One working directory of a project: the main one, or a worktree."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.id = hashlib.sha256(str(path).encode()).hexdigest()[:12]
        self.branch = self.head = ""
        self.main: Checkout = self
        self._known: dict = {}
        self._read_at = ""
        self._reading: Future | None = None

    @property
    def harness(self) -> bool:
        return harness.present(self.path)

    # An agent that submits a plan looks here first, and opens a tab of its own only
    # if nobody would see the plan. What the files mean is said in the repository's
    # scripts/_review.py.

    @property
    def presence(self) -> Path:
        return self.path / ".poise" / "dashboard"

    def offer(self) -> None:
        """The page is on screen and free to show a plan."""
        if (self.path / "scripts" / "plan_review.py").is_file():
            self.presence.parent.mkdir(exist_ok=True)
            self.presence.touch()

    def watching(self, slug: str) -> None:
        """The page shows this plan's review."""
        home = self.path / ".poise" / "reviews" / slug
        if (home / "state.json").is_file():
            if not self.presence.exists():
                self.presence.touch()
            (home / "watched").touch()

    def asked(self) -> dict | None:
        """The plan an agent wants shown, and when it said so."""
        try:
            found = json.loads((self.path / ".poise" / "show.json").read_text())
            return {"id": self.id, "slug": str(found["slug"]), "at": int(found["at"])}
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def review_state(self, slug: str) -> dict:
        try:
            state = json.loads((self.path / ".poise" / "reviews" / slug / "state.json").read_text())
        except (OSError, ValueError):
            return {}
        return state if isinstance(state, dict) else {}

    def stamp(self) -> str:
        """Changes when a document, a rule, a review or a commit does. Cheap enough to ask every second."""
        seen = [self.head, self.branch, self.main.head, str(self.harness)]
        files = [str(self.path / name) for name in ("poise.json", "AGENTS.md", "scripts/.poise-manifest.json")]
        for folder, folders, names in os.walk(self.path / "docs"):  # much faster than Path.rglob
            folders.sort()
            files += [os.path.join(folder, name) for name in sorted(names) if name.endswith(".md")]
        for path in files:
            try:
                info = os.stat(path)
            except OSError:
                continue
            seen.append(f"{path} {info.st_mtime_ns} {info.st_size}")
        # A review by its version: saving a draft comment is not news.
        for path in sorted((self.path / ".poise" / "reviews").glob("*/state.json")):
            seen.append(f"{path.parent.name} {self.review_state(path.parent.name).get('version')}")
        return hashlib.sha256("\n".join(seen).encode()).hexdigest()[:16]

    def touched(self) -> set[str] | None:
        """The plan files that are new or different in this worktree since it left the main checkout. None: cannot say."""
        base = (git(self.path, "merge-base", "HEAD", self.main.head) or "").strip() if self.main is not self and self.main.head else ""
        listed = [git(self.path, "diff", "--name-only", "--relative", "--no-renames", base, "--", PLANS),
                  git(self.path, "ls-files", "--others", "--", PLANS)] if base else [None]
        return None if None in listed else {line for lines in listed for line in lines.splitlines()}

    def copies(self, slugs: list[str], touched: set[str] | None) -> set[str]:
        """Open plans that this worktree only carries along: nobody changed or submitted them here."""
        if touched is None:
            return set()
        return {slug for slug in slugs if self.review_state(slug).get("status") not in ("pending", "changes_requested")
                and (f"{PLANS}/active/{slug}.md" not in touched or self._same(f"{PLANS}/active/{slug}.md"))}

    def _same(self, name: str) -> bool:
        try:
            return (self.path / name).read_bytes() == (self.main.path / name).read_bytes()
        except OSError:
            return False

    def _read(self) -> dict:
        touched = self.touched()
        # Completed here and not in the main checkout: work that is not merged yet.
        finished = None if touched is None else [Path(name).stem for name in sorted(touched)
                                                 if name.startswith(f"{PLANS}/completed/") and not (self.main.path / name).exists()]
        try:
            said = harness.call(self.path, "summary", finished=finished)
        except harness.Failed as error:
            return {"problem": str(error)}
        copies = self.copies([plan["slug"] for plan in said["plans"]], touched)
        changed = (git(self.path, "log", "-1", "--format=%cI") or "").strip()
        return {**said, "changed": changed, "plans": [plan for plan in said["plans"] if plan["slug"] not in copies]}

    def describe(self, pool: ThreadPoolExecutor) -> tuple[dict, Future | None]:
        """What the list of projects says about it. Read again in the background when something changed."""
        stamp = self.stamp()
        if self._reading and self._reading.done():
            self._known, self._reading = self._reading.result(), None
        if self.harness and self._read_at != stamp and not self._reading:
            self._read_at, self._reading = stamp, pool.submit(self._read)
        known = self._known if self.harness else {}
        return {"name": "", "description": "", "problem": "", "changed": "", "documents": {}, "plans": [], "finished": [], **known,
                "id": self.id, "path": str(self.path), "folder": self.path.name, "branch": self.branch or self.head[:7], "main": self.main is self,
                "harness": self.harness, "stamp": stamp, "reading": self.harness and not known, "behind": self._reading is not None}, self._reading


class Projects:
    """`opened` is always shown. View only, it is the only one: an agent does not get to read the others."""

    def __init__(self, opened: Path | None, view_only: bool) -> None:
        self.view_only = view_only
        self._opened = opened
        self._checkouts: dict[Path, Checkout] = {}
        self._projects: list[tuple[Path, list[Checkout]]] = []
        self._looked = 0.0
        self._offered: set[Checkout] = set()
        # A page's long poll can still run while the dashboard stops. What it says then is
        # dropped, or an agent would wait for a dashboard that is gone.
        self._presence = threading.Lock()
        self._left = False
        self._lock = threading.RLock()
        # Apart, so that a harness that hangs does not keep git from answering.
        self._readers = ThreadPoolExecutor(max_workers=4, thread_name_prefix="read")
        self._lookers = ThreadPoolExecutor(max_workers=4, thread_name_prefix="look")
        if opened and not view_only:
            try:
                self._remember(opened)
            except Refused:
                pass  # it is shown all the same, until the dashboard stops

    # ── the list ─────────────────────────────────────────────────────────────

    def _saved(self) -> list[Path]:
        try:
            found = json.loads(register().read_text(encoding="utf-8"))["projects"]
            return [Path(path) for path in found if isinstance(path, str)]
        except (OSError, ValueError, KeyError, TypeError):
            return []

    def _save(self, paths: list[Path]) -> None:
        target = register()
        scratch = target.with_name(f"{target.name}.{os.getpid()}.tmp")
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            scratch.write_text(json.dumps({"projects": [str(path) for path in paths]}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            os.replace(scratch, target)
        except OSError as error:
            raise Refused(f"The list of projects cannot be saved in {target}: {error.strerror}.") from error

    def _remember(self, path: Path) -> Path:
        home = worktrees(path)[0]
        with self._lock:
            saved = self._saved()
            if home not in saved:
                self._save([*saved, home])
            self._looked = 0
        return home

    def add(self, given: object) -> str:
        """Put a repository on the list, by any directory in it. Returns where it is."""
        text = str(given or "").strip().strip("'\"").removeprefix("file://")
        path = Path(text).expanduser()
        if not text or not path.is_absolute():
            raise Refused("Enter the full path of the repository, like ~/code/shop.")
        path = path.resolve()
        if not path.is_dir():
            raise Refused(f"There is no folder at {path}.")
        found = locate(path)
        if found is None:
            raise Refused(f"{path} is not a git repository.")
        return str(self._remember(found))

    def remove(self, given: object) -> None:
        """Take a project off the list. Nothing in it is touched."""
        with self._lock:
            path = Path(str(given))
            if path not in [home for home, _ in self.all()]:
                raise Refused("This project is not on the list.")
            self._save([item for item in self._saved() if path not in (item, worktrees(item)[0] if item.is_dir() else item)])
            if self._opened and worktrees(self._opened)[0] == path:
                self._opened = None
            self._looked = 0

    # ── what is there ────────────────────────────────────────────────────────

    def all(self) -> list[tuple[Path, list[Checkout]]]:
        with self._lock:
            if time.monotonic() - self._looked < LOOK_AGAIN and self._looked:
                return self._projects
            paths = [] if self.view_only else self._saved()
            if self._opened:
                paths.append(self._opened)
            out: dict[Path, list[Checkout]] = {}
            for home, trees in self._lookers.map(lambda path: worktrees(path) if path.is_dir() else (path, []), paths):
                if home in out:
                    continue
                out[home] = [self._checkouts.setdefault(tree["path"], Checkout(tree["path"])) for tree in trees]
                for checkout, tree in zip(out[home], trees):
                    checkout.branch, checkout.head, checkout.main = tree["branch"], tree["head"], out[home][0]
            self._projects, self._looked = list(out.items()), time.monotonic()
            return self._projects

    def checkouts(self) -> list[Checkout]:
        return [checkout for _, checkouts in self.all() for checkout in checkouts]

    def find(self, wanted: str) -> Checkout:
        for checkout in self.checkouts():
            if checkout.id == wanted:
                return checkout
        raise harness.Failed("This worktree is no longer there, or its project was taken off the list.", 404)

    def describe(self, wait: float = 0) -> list[dict]:
        """Every project with its checkouts. What is not read after `wait` seconds says so."""
        until = time.monotonic() + wait
        while True:
            busy, out = [], []
            for home, checkouts in self.all():
                said = []
                for checkout in checkouts:
                    with self._lock:
                        about, reading = checkout.describe(self._readers)
                    said.append(about)
                    busy += [reading] if reading else []
                named = next((item for item in said if item["name"]), {})
                out.append({"path": str(home), "name": named.get("name") or home.name, "description": named.get("description", ""), "checkouts": said})
            if not busy or time.monotonic() >= until:
                return sorted(out, key=lambda item: (not any(checkout["harness"] for checkout in item["checkouts"]), item["name"].lower(), item["path"]))
            time.sleep(0.05)

    # ── the plan an agent wants shown ────────────────────────────────────────

    def asked(self) -> dict | None:
        """The newest request, from any worktree of any project."""
        found = [show for show in (checkout.asked() for checkout in self.checkouts()) if show]
        newest = max(found, key=lambda show: show["at"], default=None)
        return newest and {**newest, "at": str(newest["at"])}

    def offer(self) -> None:
        """A page is on screen and free to show a plan. View only, the dashboard never offers itself."""
        for checkout in [] if self.view_only else self.checkouts():
            with self._presence:
                if self._left:
                    return
                try:
                    checkout.offer()
                    self._offered.add(checkout)
                except OSError:
                    continue  # read only, or just removed: its plans open in a tab

    def watching(self, checkout: Checkout, slug: str) -> None:
        with self._presence:
            if not self.view_only and not self._left:
                self._offered.add(checkout)
                checkout.watching(slug)

    def leave(self) -> None:
        with self._presence:
            self._left = True
            for checkout in list(self._offered):
                try:
                    checkout.presence.unlink(missing_ok=True)
                except OSError:
                    pass
        for pool in (self._readers, self._lookers):
            pool.shutdown(wait=False, cancel_futures=True)


def locate(start: Path) -> Path | None:
    """The harness a directory belongs to, going up, or else its git repository."""
    nearest = next((path for path in (start, *start.parents) if harness.present(path)), None)
    if nearest:
        return nearest
    top = (git(start, "rev-parse", "--show-toplevel") or "").strip()
    if top:
        return Path(top).resolve()
    return start if (git(start, "rev-parse", "--is-bare-repository") or "").strip() == "true" else None
