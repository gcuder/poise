"""The dashboard's web server: this machine only, and only with the link's token.

It serves the page, answers questions through harness.py, and hosts the plan
review page that ships with the repository's harness, so a plan is reviewed
here exactly as in the tab an agent opens. Two things can be written: a
decision on a plan, and poise.json.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import mimetypes
import re
import secrets
import socketserver
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from . import harness, settings

STATIC = Path(__file__).resolve().parent / "static"
MAX_POST = 1_000_000
IMAGES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"}
TYPES = {".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8",
         ".svg": "image/svg+xml"}
POLICY = ("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; "
          "font-src data:; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
REVIEW_POLICY = ("default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; "
                 "font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
REVIEW = re.compile(r"^/review/([^/]+)/(api/\w+)?$")


class _Server(ThreadingHTTPServer):
    daemon_threads = True

    def server_bind(self) -> None:
        # HTTPServer looks up this machine's name here, which can take half a minute.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


class Dashboard:
    def __init__(self, repo: Path, port: int = 0, view_only: bool = False) -> None:
        self.repo, self.view_only = repo, view_only
        self.token = secrets.token_urlsafe(32)
        self.server = _Server(("127.0.0.1", port), type("Handler", (_Handler,), {"app": self}))
        self.port = self.server.server_address[1]

    @property
    def url(self) -> str:
        # In the fragment, the token is never sent in a request line or a Referer.
        return f"http://127.0.0.1:{self.port}/#{self.token}"

    def serve(self) -> None:
        self.server.serve_forever(poll_interval=0.2)

    # An agent that submits a plan looks here first, and opens a tab of its own only
    # if nobody would see the plan. What the files mean is said in the repository's
    # scripts/_review.py. View only, the dashboard never offers itself.

    @property
    def presence(self) -> Path:
        return self.repo / ".poise" / "dashboard"

    def offer(self) -> None:
        """The page is on screen and free to show a plan."""
        if not self.view_only and (self.repo / "scripts" / "plan_review.py").is_file():
            self.presence.parent.mkdir(exist_ok=True)
            self.presence.touch()

    def watching(self, slug: str) -> None:
        """The page shows this plan's review."""
        home = self.repo / ".poise" / "reviews" / slug
        if not self.view_only and (home / "state.json").is_file():
            if not self.presence.exists():
                self.presence.touch()
            (home / "watched").touch()

    def asked(self) -> dict | None:
        """The plan an agent wants shown, and when it said so."""
        try:
            found = json.loads((self.repo / ".poise" / "show.json").read_text())
            return {"slug": str(found["slug"]), "at": str(found["at"])}
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def leave(self) -> None:
        if not self.view_only:
            self.presence.unlink(missing_ok=True)

    def review_state(self, slug: str) -> dict:
        try:
            state = json.loads((self.repo / ".poise" / "reviews" / slug / "state.json").read_text())
        except (OSError, ValueError):
            return {}
        return state if isinstance(state, dict) else {}

    def stamp(self) -> str:
        """Changes when a document, a rule or a review does. Cheap enough to ask every second."""
        seen = []
        for path in [self.repo / "poise.json", self.repo / "AGENTS.md", self.repo / "scripts" / ".poise-manifest.json",
                     *sorted((self.repo / "docs").rglob("*.md"))]:
            try:
                info = path.stat()
            except OSError:
                continue
            seen.append(f"{path} {info.st_mtime_ns} {info.st_size}")
        # A review by its version: saving a draft comment is not news.
        for path in sorted((self.repo / ".poise" / "reviews").glob("*/state.json")):
            seen.append(f"{path.parent.name} {self.review_state(path.parent.name).get('version')}")
        return hashlib.sha256("\n".join(seen).encode()).hexdigest()[:16]


class _Handler(BaseHTTPRequestHandler):
    app: Dashboard
    protocol_version = "HTTP/1.1"
    server_version, sys_version = "poise", ""

    def log_message(self, *args: object) -> None:
        pass

    # ── plumbing ─────────────────────────────────────────────────────────────

    def _send(self, code: int, body: bytes, kind: str, extra: dict[str, str] | None = None) -> None:
        self.send_response(code)
        headers = {"Content-Type": kind, "Content-Length": str(len(body)), "Cache-Control": "no-store",
                   "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"}
        if self.close_connection:  # say so, or the browser sends its next request into a closed connection
            headers["Connection"] = "close"
        for name, value in {**headers, **(extra or {})}.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, code: int, data: dict) -> None:
        self._send(code, json.dumps(data, ensure_ascii=False).encode(), "application/json")

    def _ours(self) -> bool:
        """Asked by this server's own pages. A name that resolves here is someone else's page."""
        origin = f"127.0.0.1:{self.app.port}"
        return self.headers.get("Host") == origin and self.headers.get("Origin") in (None, f"http://{origin}")

    def _trusted(self) -> bool:
        return hmac.compare_digest((self.headers.get("X-Poise-Token") or "").encode(), self.app.token.encode())

    def _refuse(self, message: str) -> None:
        self.rfile.read(max(0, min(int(self.headers.get("Content-Length") or 0), MAX_POST)))
        self.close_connection = True
        self._json(403, {"error": message})

    def _run(self, work) -> None:  # noqa: ANN001
        path = unquote(urlsplit(self.path).path)
        try:
            if not self._ours() or ("/api/" in path and not self._trusted()):
                self._refuse("This link is no longer valid. Use the one the running dashboard printed.")
            else:
                work(path)
        except (harness.Failed, settings.Refused) as error:
            self._json(error.status, {"error": str(error)})
        except (ValueError, KeyError, TypeError, AttributeError) as error:
            self._json(400, {"error": f"The request is not valid: {error}"})
        except OSError:
            self.close_connection = True  # the tab went away

    def do_GET(self) -> None:
        self._run(self._get)

    def do_POST(self) -> None:
        self._run(self._post)

    # ── reading ──────────────────────────────────────────────────────────────

    def _get(self, path: str) -> None:
        query = {key: values[0] for key, values in parse_qs(urlsplit(self.path).query).items()}
        review = REVIEW.match(path)
        if review:
            self._review_page(review.group(1), review.group(2), query)
        elif path == "/api/stamp":
            self._json(200, {"stamp": self.app.stamp(), "show": self.app.asked()})
            if "free" in query:  # after the answer: what is asked from now on is news to the page
                self.app.offer()
        elif path == "/api/repository":
            stamp = self.app.stamp()  # taken first: a change while reading is then seen as news
            self._json(200, {**harness.call(self.app.repo, "repository"), "stamp": stamp, "view_only": self.app.view_only})
        elif path == "/api/quality":
            self._json(200, harness.call(self.app.repo, "quality"))
        elif path == "/api/image":
            self._image(query.get("path", ""))
        else:
            self._static(path)

    def _static(self, path: str) -> None:
        target = (STATIC / (path.lstrip("/") or "index.html")).resolve()
        if STATIC not in target.parents or not target.is_file():
            self._json(404, {"error": "Not found."})
            return
        self._send(200, target.read_bytes(), TYPES.get(target.suffix, "application/octet-stream"),
                   {"Content-Security-Policy": POLICY, "X-Frame-Options": "DENY"})

    def _image(self, name: str) -> None:
        """A picture that a document shows. Nothing else in the repository is served."""
        target = (self.app.repo / name).resolve()
        if self.app.repo not in target.parents or target.suffix.lower() not in IMAGES or not target.is_file():
            self._json(404, {"error": "Not found."})
            return
        self._send(200, target.read_bytes(), mimetypes.guess_type(target.name)[0] or "application/octet-stream")

    def _slug(self, slug: str) -> str:
        if slug.startswith(".") or "\\" in slug:
            raise ValueError("no such plan")
        return slug

    def _review_page(self, slug: str, call: str | None, query: dict[str, str]) -> None:
        slug = self._slug(slug)
        if call == "api/review":
            self._json(200, harness.call(self.app.repo, "review-view", slug=slug, revision=int(query.get("revision") or 0)))
        elif call == "api/wait":
            version, until = int(query.get("version") or 0), time.monotonic() + 20
            while time.monotonic() < until and self.app.review_state(slug).get("version") == version:
                self.app.watching(slug)
                time.sleep(0.25)
            self._json(200, {"version": self.app.review_state(slug).get("version")})
        elif call is None:
            scripts, nonce = self.app.repo / "scripts", secrets.token_urlsafe(16)
            try:
                html = (scripts / "plan_review.html").read_text(encoding="utf-8")
                fonts = (scripts / "plan_fonts.css").read_text(encoding="utf-8")
            except FileNotFoundError:
                raise harness.Failed("Plan review is not installed here. Say “upgrade harness” to your agent.", 404) from None
            # At its own address the page asks for /api/…; under this path the calls have to be relative.
            html = html.replace('"/api/', '"api/').replace("`/api/", "`api/").replace("__NONCE__", nonce).replace("__FONTS__", fonts)
            self._send(200, html.encode(), "text/html; charset=utf-8",
                       {"Content-Security-Policy": REVIEW_POLICY.format(nonce=nonce), "X-Frame-Options": "SAMEORIGIN"})
        else:
            self._json(404, {"error": "Not found."})

    # ── writing ──────────────────────────────────────────────────────────────

    def _post(self, path: str) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= MAX_POST:
            self.close_connection = True
            raise ValueError("it is empty or too large")
        data = json.loads(self.rfile.read(length))
        review = REVIEW.match(path)
        if path == "/api/settings/preview":
            self._json(200, settings.prepare(self.app.repo, data.get("changes"))[2])
        elif self.app.view_only:
            self._json(403, {"error": "An agent started this dashboard, so it can only show things. "
                                      "Run poise-dashboard in your own terminal to decide or change settings."})
        elif path == "/api/settings":
            self._json(200, settings.save(self.app.repo, data.get("changes"), data.get("digest")))
        elif review and review.group(2) in ("api/submit", "api/draft", "api/decide"):
            given = {key: data.get(key) for key in ("digest", "comments", "general", "decision")}
            self._json(200, harness.call(self.app.repo, f"review-{review.group(2)[4:]}", **given, slug=self._slug(review.group(1))))
        else:
            self._json(404, {"error": "Not found."})
