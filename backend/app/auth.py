import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import PureWindowsPath

from fastapi import HTTPException, Request, Response

from .schemas import USER_ID_PATTERN, LoginRequest, RegisterRequest
from .storage import Workspace, guarded_path, prepare_private_directory, replace_files
from .teams import add_default_member


SESSION_COOKIE = "teamsync_session"
SESSION_SECONDS = 7 * 24 * 60 * 60
USER_FIELDS = ("id", "name", "role", "default_provider")
DEMO_USERS = [
    {"id": "jsh", "name": "정석현", "role": "PM / Architect", "default_provider": "claude_cli"},
    {"id": "alice", "name": "앨리스", "role": "Backend", "default_provider": "codex_cli"},
    {"id": "bob", "name": "밥", "role": "Frontend / ML", "default_provider": "gemini_cli"},
]


def valid_user_id(value: str | None) -> bool:
    return bool(value and re.fullmatch(USER_ID_PATTERN, value) and not PureWindowsPath(value).is_reserved())


def password_hash(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**15, r=8, p=1, maxmem=64 * 1024**2)


def session_tokens(request: Request) -> list[str]:
    authorization = request.headers.get("Authorization", "")
    bearer = re.fullmatch(r"(?i:Bearer) ([a-zA-Z0-9_-]{43})", authorization)
    cookie = request.cookies.get(SESSION_COOKIE, "")
    candidates = [bearer[1]] if bearer else []
    if re.fullmatch(r"[a-zA-Z0-9_-]{43}", cookie) and cookie not in candidates:
        candidates.append(cookie)
    return candidates


def token_digest(token: str) -> bytes:
    return hashlib.sha256(token.encode("ascii")).digest()


def public_user(row: sqlite3.Row) -> dict:
    return {field: row[field] for field in USER_FIELDS}


class AuthStore:
    def __init__(self, workspace: Workspace):
        self.workspace = workspace
        self.mode = os.getenv("TEAMSYNC_AUTH_MODE", "hybrid").strip().lower()
        if self.mode not in {"hybrid", "strict"}:
            raise ValueError("Invalid TEAMSYNC_AUTH_MODE.")
        self.cookie_secure = os.getenv("TEAMSYNC_COOKIE_SECURE", "auto").strip().lower()
        if self.cookie_secure not in {"auto", "true", "false"}:
            raise ValueError("Invalid TEAMSYNC_COOKIE_SECURE.")
        self.trust_proxy = os.getenv("TEAMSYNC_TRUST_PROXY") == "1"

    def secure_cookie(self, request: Request) -> bool:
        if self.cookie_secure != "auto":
            return self.cookie_secure == "true"
        forwarded = request.headers.get("X-Forwarded-Proto", "").strip().lower()
        return request.url.scheme == "https" or (self.trust_proxy and forwarded == "https")

    @contextmanager
    def database(self):
        root = guarded_path(self.workspace.base, [".teamsync_auth"])
        path = guarded_path(root, ["auth.sqlite3"])
        with closing(sqlite3.connect(path)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            yield db

    def initialize(self):
        prepare_private_directory(guarded_path(self.workspace.base, [".teamsync_auth"]))
        with self.database() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,
                    default_provider TEXT NOT NULL, salt BLOB NOT NULL,
                    password_hash BLOB NOT NULL, demo INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    digest BLOB PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL
                );
            """)
            if self.mode == "hybrid":
                for user in DEMO_USERS:
                    if not db.execute("SELECT 1 FROM users WHERE id=?", (user["id"],)).fetchone():
                        salt = secrets.token_bytes(16)
                        db.execute("INSERT OR IGNORE INTO users VALUES (?, ?, ?, ?, ?, ?, 1)",
                                   (*user.values(), salt, password_hash("demo1234", salt)))

    def users(self) -> list[dict]:
        with self.database() as db:
            return [public_user(row) for row in db.execute(
                "SELECT * FROM users WHERE demo=0 OR ? ORDER BY rowid", (self.mode == "hybrid",))]

    def user(self, user_id: str) -> dict | None:
        with self.database() as db:
            row = db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        return public_user(row) if row else None

    def session_user(self, request: Request) -> dict | None:
        tokens = session_tokens(request)
        if tokens:
            with self.database() as db:
                for token in tokens:
                    row = db.execute(
                        "SELECT users.* FROM sessions JOIN users ON users.id=sessions.user_id "
                        "WHERE digest=? AND expires_at>? AND (demo=0 OR ?)",
                        (token_digest(token), int(time.time()), self.mode == "hybrid"),
                    ).fetchone()
                    if row:
                        return public_user(row)
        return None

    def user_context(self, request: Request, demo_id: str | None, *, require_auth: bool = False) -> str:
        session = self.session_user(request)
        if session:
            return session["id"]
        if self.mode == "strict":
            raise HTTPException(401, "Authentication required.")
        if not valid_user_id(demo_id):
            if require_auth:
                raise HTTPException(401, "Authentication required.")
            raise HTTPException(400, "A valid X-User-Id header is required.")
        with self.database() as db:
            if db.execute("SELECT 1 FROM users WHERE id=? AND demo=0", (demo_id,)).fetchone():
                raise HTTPException(401, "Authentication required.")
        return demo_id

    def register(self, request: RegisterRequest) -> tuple[dict, str]:
        if not valid_user_id(request.user_id) or not request.name.strip() or not request.role.strip():
            raise HTTPException(422, "Invalid user profile.")
        user = {"id": request.user_id, "name": request.name.strip(),
                "role": request.role.strip(), "default_provider": request.default_provider}
        salt = secrets.token_bytes(16)
        hashed = password_hash(request.password, salt)
        with self.workspace.transaction():
            with self.database() as db:
                db.execute("BEGIN IMMEDIATE")
                if db.execute("SELECT 1 FROM users WHERE id=?", (request.user_id,)).fetchone():
                    raise HTTPException(409, "User ID is already in use.")
                target = self.workspace.path(request.user_id, "scratchpad.md")
                private_memory = guarded_path(self.workspace.base, [".ai_internal", "users", request.user_id])
                if target.parent.exists() or private_memory.exists():
                    raise HTTPException(409, "User ID is already in use.")
                with replace_files({target: b"# Scratchpad\n"}):
                    db.execute("INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, 0)", (*user.values(), salt, hashed))
                    if self.mode == "hybrid":
                        add_default_member(db, request.user_id)
                    token = self.create_session(db, request.user_id)
                    db.commit()
        return user, token

    def login(self, request: LoginRequest) -> tuple[dict, str]:
        with self.database() as db:
            row = db.execute("SELECT * FROM users WHERE id=? AND (demo=0 OR ?)",
                             (request.user_id, self.mode == "hybrid")).fetchone()
            hashed = password_hash(request.password, row["salt"] if row else bytes(16))
            if row is None or not hmac.compare_digest(row["password_hash"], hashed):
                raise HTTPException(401, "Invalid user ID or password.")
            return public_user(row), self.create_session(db, row["id"])

    @staticmethod
    def create_session(db: sqlite3.Connection, user_id: str) -> str:
        token = secrets.token_urlsafe(32)
        timestamp = int(time.time())
        db.execute("DELETE FROM sessions WHERE expires_at<=?", (timestamp,))
        db.execute("INSERT INTO sessions VALUES (?, ?, ?)", (token_digest(token), user_id, timestamp + SESSION_SECONDS))
        return token

    def logout(self, request: Request, response: Response):
        with self.database() as db:
            db.executemany("DELETE FROM sessions WHERE digest=?", [(token_digest(t),) for t in session_tokens(request)])
        response.delete_cookie(SESSION_COOKIE, httponly=True, samesite="lax", secure=self.secure_cookie(request))

    def state(self, user: dict | None) -> dict:
        return {"authenticated": user is not None, "auth_mode": self.mode, "user": user}

    def start_session(self, request: Request, response: Response, result: tuple[dict, str]) -> dict:
        user, token = result
        response.headers["Cache-Control"] = "no-store"
        response.set_cookie(SESSION_COOKIE, token, httponly=True, samesite="lax",
                            secure=self.secure_cookie(request), max_age=SESSION_SECONDS)
        return self.state(user)
