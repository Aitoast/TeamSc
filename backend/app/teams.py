import hashlib
import re
import secrets
import sqlite3
from datetime import datetime, timedelta
from shutil import rmtree
from typing import TYPE_CHECKING

from fastapi import HTTPException

from .ai_memory import Memory, empty_team_state, team_records
from .schemas import TeamCreateRequest, TeamInviteRequest
from .storage import DEFAULT_TEAM, Workspace, human_text, now, replace_files

if TYPE_CHECKING:
    from .auth import AuthStore


TEAM_DETAILS = """
    SELECT t.id, t.name, t.description, m.role, t.created_at,
           (SELECT count(*) FROM team_members WHERE team_id=t.id) AS member_count
    FROM team_members m JOIN teams t ON t.id=m.team_id
    WHERE m.user_id=?
"""
CODE_PATTERN = re.compile(r"TSI-[A-Z0-9]{4}-[A-Z0-9]{4}")
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def add_default_member(db: sqlite3.Connection, user: str, role: str = "member") -> None:
    db.execute("INSERT OR IGNORE INTO team_members VALUES (?, ?, ?, ?)",
               (DEFAULT_TEAM, user, role, now().isoformat()))


def code_digest(code: str) -> str:
    return hashlib.sha256(code.encode("ascii")).hexdigest()


class TeamStore:
    def __init__(self, auth: "AuthStore", workspace: Workspace, memory: Memory):
        self.auth = auth
        self.workspace = workspace
        self.memory = memory

    def initialize(self) -> None:
        with self.auth.database() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS teams (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
                    created_by TEXT NOT NULL, created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS team_members (
                    team_id TEXT NOT NULL REFERENCES teams(id), user_id TEXT NOT NULL,
                    role TEXT NOT NULL CHECK(role IN ('owner', 'member')), joined_at TEXT NOT NULL,
                    PRIMARY KEY (team_id, user_id)
                );
                CREATE INDEX IF NOT EXISTS team_members_by_user ON team_members(user_id);
                CREATE TABLE IF NOT EXISTS team_invites (
                    code_hash TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id),
                    created_by TEXT NOT NULL, expires_at TEXT NOT NULL,
                    max_uses INTEGER NOT NULL, uses INTEGER NOT NULL, created_at TEXT NOT NULL
                );
            """)
            hybrid = self.auth.mode == "hybrid"
            default = db.execute("INSERT OR IGNORE INTO teams VALUES (?, ?, ?, ?, ?)",
                                 (DEFAULT_TEAM, "TeamSync 기본 팀", "기본 공용 협업 공간",
                                  "jsh" if hybrid else "system", now().isoformat()))
            if hybrid:
                for user in ("jsh", "alice", "bob"):
                    add_default_member(db, user, "owner" if user == "jsh" else "member")
                if default.rowcount:
                    # Before teams were introduced, every hybrid account could use the default workspace.
                    for user in db.execute("SELECT id FROM users WHERE demo=0"):
                        add_default_member(db, user["id"])

    @staticmethod
    def _require_member(db: sqlite3.Connection, user: str, team_id: str) -> None:
        if not db.execute("SELECT 1 FROM team_members WHERE team_id=? AND user_id=?",
                          (team_id, user)).fetchone():
            raise HTTPException(403, "Team membership is required.")

    def require_member(self, user: str, team_id: str) -> None:
        with self.auth.database() as db:
            self._require_member(db, user, team_id)

    def name(self, team_id: str) -> str:
        with self.auth.database() as db:
            team = db.execute("SELECT name FROM teams WHERE id=?", (team_id,)).fetchone()
        if team is None:
            raise HTTPException(404, "Team not found.")
        return team["name"]

    def list(self, user: str) -> list[dict]:
        with self.auth.database() as db:
            return [dict(row) for row in db.execute(TEAM_DETAILS + " ORDER BY t.created_at, t.id", (user,))]

    def create(self, user: str, body: TeamCreateRequest) -> dict:
        name, description = human_text(body.name.strip()), human_text(body.description.strip())
        if not name:
            raise HTTPException(422, "Team name is required.")
        timestamp = now()
        created_at = timestamp.isoformat()
        with self.workspace.transaction(), self.auth.database() as db:
            db.execute("BEGIN IMMEDIATE")
            while True:
                team_id = f"team_{secrets.token_hex(4)}"
                memory_root = self.memory.root(None, team_id=team_id)
                if (not db.execute("SELECT 1 FROM teams WHERE id=?", (team_id,)).fetchone()
                        and not self.workspace.root(None, team_id=team_id).exists()
                        and not memory_root.exists()):
                    break
            db.execute("INSERT INTO teams VALUES (?, ?, ?, ?, ?)", (team_id, name, description, user, created_at))
            db.execute("INSERT INTO team_members VALUES (?, ?, 'owner', ?)", (team_id, user, created_at))
            brief = self.workspace.path(None, "project_brief.md", team_id=team_id)
            with replace_files({brief: f"# {name}\n\n{description}\n".encode("utf-8")}):
                state = empty_team_state()
                state["latest_summary"] = description
                try:
                    self.memory.commit(None, timestamp, "seed", team_records(state, [], timestamp), team_id=team_id)
                    db.commit()
                except Exception:
                    if memory_root.is_dir():
                        rmtree(memory_root)
                    raise
        return {"id": team_id, "name": name, "description": description,
                "role": "owner", "member_count": 1, "created_at": created_at}

    def members(self, user: str, team_id: str) -> dict:
        with self.auth.database() as db:
            self._require_member(db, user, team_id)
            name = db.execute("SELECT name FROM teams WHERE id=?", (team_id,)).fetchone()["name"]
            members = db.execute("""
                SELECT m.user_id AS id, coalesce(u.name, m.user_id) AS name, m.role, m.joined_at
                FROM team_members m LEFT JOIN users u ON u.id=m.user_id
                WHERE m.team_id=? ORDER BY m.joined_at, m.user_id
            """, (team_id,)).fetchall()
        return {"team_id": team_id, "team_name": name, "members": [dict(member) for member in members]}

    def invite(self, user: str, body: TeamInviteRequest) -> dict:
        team_id = body.team_id
        timestamp = now()
        with self.auth.database() as db:
            self._require_member(db, user, team_id)
            name = db.execute("SELECT name FROM teams WHERE id=?", (team_id,)).fetchone()["name"]
            try:
                expires_at = (timestamp + timedelta(hours=body.expires_hours)).isoformat()
            except OverflowError:
                raise HTTPException(422, "Invalid invite expiry.") from None
            while True:
                payload = "".join(secrets.choice(CODE_ALPHABET) for _ in range(8))
                code = f"TSI-{payload[:4]}-{payload[4:]}"
                inserted = db.execute("""
                    INSERT INTO team_invites VALUES (?, ?, ?, ?, ?, 0, ?)
                    ON CONFLICT(code_hash) DO NOTHING
                """, (code_digest(code), team_id, user, expires_at, body.max_uses, timestamp.isoformat()))
                if inserted.rowcount:
                    break
        return {"invite_code": code, "team_id": team_id, "team_name": name,
                "expires_at": expires_at, "max_uses": body.max_uses}

    def join(self, user: str, code: str) -> dict:
        if not CODE_PATTERN.fullmatch(code):
            raise HTTPException(404, "Invite not found.")
        digest = code_digest(code)
        with self.auth.database() as db:
            db.execute("BEGIN IMMEDIATE")
            invite = db.execute("SELECT * FROM team_invites WHERE code_hash=?", (digest,)).fetchone()
            if invite is None:
                raise HTTPException(404, "Invite not found.")
            team_id = invite["team_id"]
            team = db.execute(TEAM_DETAILS + " AND t.id=?", (user, team_id)).fetchone()
            if team is None:
                timestamp = now()
                if (timestamp >= datetime.fromisoformat(invite["expires_at"])
                        or invite["uses"] >= invite["max_uses"]):
                    raise HTTPException(410, "Invite has expired or reached its usage limit.")
                db.execute("INSERT INTO team_members VALUES (?, ?, 'member', ?)",
                           (team_id, user, timestamp.isoformat()))
                db.execute("UPDATE team_invites SET uses=uses+1 WHERE code_hash=?", (digest,))
                team = db.execute(TEAM_DETAILS + " AND t.id=?", (user, team_id)).fetchone()
            return dict(team)
