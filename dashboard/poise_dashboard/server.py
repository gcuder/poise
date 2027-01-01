"""The dashboard's web server: this machine only, and only with the link's token.

It serves the page, answers questions through harness.py, and hosts the plan
review page that ships with the repository's harness, so a plan is reviewed
here exactly as in the tab an agent opens. Three things can be written: a
decision on a plan, poise.json, and the person's own list of projects.
"""

from __future__ import annotations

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
from .projects import Checkout, Projects, Refused

STATIC = Path(__file__).resolve().parent / "static"
MAX_POST = 1_000_000
IMAGES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"}
TYPES = {".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8",
         ".svg": "image/svg+xml"}
POLICY = ("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; "
          "font-src data:; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
REVIEW_POLICY = ("default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; "
                 "font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
# Each worktree has an address of its own, and everything about it is below that.
CHECKOUT = re.compile(r"^/p/([^/]+)/(.*)$", re.DOTALL)
REVIEW = re.compile(r"^review/([^/]+)/(api/\w+)?$")


class _Server(ThreadingHTTPServer):
    daemon_threads = True

    def server_bind(self) -> None:
        # HTTPServer looks up this machine's name here, which can take half a minute.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


class Dashboard:
    def __init__(self, repo: Path | None, port: int = 0, view_only: bool = False) -> None:
        self.view_only = view_only
        self.projects = Projects(repo, view_only)
        opened = repo and harness.present(repo) and self.projects.at(repo)
        self.start = f"p/{opened.id}/" if opened else ""
        self.token = secrets.token_urlsafe(32)
        self.server = _Server(("127.0.0.1", port), type("Handler", (_Handler,), {"app": self}))
        self.port = self.server.server_address[1]

    @property
    def url(self) -> str:
        # In the fragment, the token is never sent in a request line or a Referer.
        return f"http://127.0.0.1:{self.port}/{self.start}#{self.token}"

    def serve(self) -> None:
        self.server.serve_forever(poll_interval=0.2)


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
        except (harness.Failed, settings.Refused, Refused) as error:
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
        inside = CHECKOUT.match(path)
        if path == "/api/projects":
            self._json(200, {"projects": self.app.projects.describe(2 if "wait" in query else 0), "show": self.app.projects.asked(), "view_only": self.app.view_only})
            if "free" in query:  # after the answer: what is asked from now on is news to the page
                self.app.projects.offer()
        elif not inside or not inside.group(2):
            self._static("" if inside else path)
        else:
            self._get_inside(self.app.projects.find(inside.group(1)), inside.group(2), query)

    def _get_inside(self, checkout: Checkout, path: str, query: dict[str, str]) -> None:
        review = REVIEW.match(path)
        if review:
            self._review_page(checkout, review.group(1), review.group(2), query)
        elif path == "api/repository":
            stamp = checkout.stamp()  # taken first: a change while reading is then seen as news
            answer = harness.call(checkout.path, "repository")
            copies = checkout.copies([plan["slug"] for plan in answer["plans"] if plan["active"]], checkout.touched())
            for plan in answer["plans"]:
                plan["copy"] = plan["active"] and plan["slug"] in copies
            self._json(200, {**answer, "stamp": stamp, "view_only": self.app.view_only, "worktree": checkout.main is not checkout, "branch": checkout.branch})
        elif path == "api/quality":
            self._json(200, harness.call(checkout.path, "quality"))
        elif path == "api/image":
            self._image(checkout.path, query.get("path", ""))
        else:
            self._json(404, {"error": "Not found."})

    def _static(self, path: str) -> None:
        target = (STATIC / (path.lstrip("/") or "index.html")).resolve()
        if STATIC not in target.parents or not target.is_file():
            self._json(404, {"error": "Not found."})
            return
        self._send(200, target.read_bytes(), TYPES.get(target.suffix, "application/octet-stream"),
                   {"Content-Security-Policy": POLICY, "X-Frame-Options": "DENY"})

    def _image(self, repo: Path, name: str) -> None:
        """A picture that a document shows. Nothing else in the repository is served."""
        target = (repo / name).resolve()
        if repo not in target.parents or target.suffix.lower() not in IMAGES or not target.is_file():
            self._json(404, {"error": "Not found."})
            return
        self._send(200, target.read_bytes(), mimetypes.guess_type(target.name)[0] or "application/octet-stream")

    def _slug(self, slug: str) -> str:
        if slug.startswith(".") or "\\" in slug:
            raise ValueError("no such plan")
        return slug

    def _review_page(self, checkout: Checkout, slug: str, call: str | None, query: dict[str, str]) -> None:
        slug = self._slug(slug)
        if call == "api/review":
            self._json(200, harness.call(checkout.path, "review-view", slug=slug, revision=int(query.get("revision") or 0)))
        elif call == "api/wait":
            version, until = int(query.get("version") or 0), time.monotonic() + 20
            while time.monotonic() < until and checkout.review_state(slug).get("version") == version:
                self.app.projects.watching(checkout, slug)
                time.sleep(0.25)
            self._json(200, {"version": checkout.review_state(slug).get("version")})
        elif call is None:
            scripts, nonce = checkout.path / "scripts", secrets.token_urlsafe(16)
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
        inside = CHECKOUT.match(path)
        checkout, path = (self.app.projects.find(inside.group(1)), inside.group(2)) if inside else (None, path)
        review = REVIEW.match(path)
        if checkout and path == "api/settings/preview":
            self._json(200, settings.prepare(checkout.path, data.get("changes"))[2])
        elif self.app.view_only:
            self._json(403, {"error": "An agent started this dashboard, so it can only show things. "
                                      "Run poise in your own terminal to decide or change settings."})
        elif path == "/api/projects/add":
            self._json(200, {"path": self.app.projects.add(data.get("path"))})
        elif path == "/api/projects/remove":
            self.app.projects.remove(data.get("path"))
            self._json(200, {"removed": True})
        elif checkout and path == "api/settings":
            self._json(200, settings.save(checkout.path, data.get("changes"), data.get("digest")))
        elif checkout and review and review.group(2) in ("api/submit", "api/draft", "api/decide"):
            given = {key: data.get(key) for key in ("digest", "comments", "general", "decision")}
            self._json(200, harness.call(checkout.path, f"review-{review.group(2)[4:]}", **given, slug=self._slug(review.group(1))))
        else:
            self._json(404, {"error": "Not found."})
