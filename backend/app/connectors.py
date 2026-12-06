import os
import re
import shutil
import signal
import subprocess
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, RLock, Thread
from urllib.parse import parse_qsl, urlsplit
from uuid import uuid4

from fastapi import HTTPException

from .providers import HELPERS, CliAdapter, bundled_launcher, cli_profile, isolated_cli_environment
from .storage import guarded_path, now, prepare_private_directory


LOGIN_TIMEOUT = 300
METHODS = {"claude_cli": "oauth_url", "codex_cli": "device_code", "gemini_cli": "local_bridge_recommended"}
COMMANDS = {"claude_cli": ["auth", "login"], "codex_cli": ["login", "--device-auth"]}
CREDENTIALS = {"claude_cli": ".credentials.json", "codex_cli": "auth.json"}
ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
CODE = re.compile(r"(?<![\w-])([A-Z0-9]{4,5}-[A-Z0-9]{4,5})(?![\w-])")
CLAUDE_HOSTS = {"claude.ai", "auth.claude.com", "platform.claude.com", "console.anthropic.com"}
OAUTH_FIELDS = {"code", "client_id", "response_type", "redirect_uri", "scope", "code_challenge",
                "code_challenge_method", "state"}
INSTRUCTIONS = {
    "pending": "브라우저에서 로그인 링크를 열고, 표시된 코드가 있으면 입력하세요.",
    "connected": "격리 프로필에 로그인했습니다.",
    "failed": "CLI 로그인에 실패했습니다.",
    "expired": "로그인 시간이 만료되었습니다.",
    "cancelled": "로그인이 취소되었습니다.",
    "idle": "진행 중인 로그인이 없습니다.",
}


def login_url(provider: str, line: str) -> str | None:
    for raw in re.findall(r"https://[^\s<>\"'\x00-\x1f]{1,4096}", line):
        candidate = raw.rstrip(".,);]")
        if provider == "codex_cli":
            if candidate == "https://auth.openai.com/codex/device":
                return candidate
            continue
        try:
            parts = urlsplit(candidate)
            fields = parse_qsl(parts.query, keep_blank_values=True, strict_parsing=True, max_num_fields=12)
            if (parts.netloc in CLAUDE_HOSTS and parts.path == "/oauth/authorize" and not parts.fragment
                    and all(key in OAUTH_FIELDS and (key != "code" or value == "true") for key, value in fields)
                    and len(dict(fields)) == len(fields)):
                redirect = dict(fields).get("redirect_uri")
                if redirect:
                    target = urlsplit(redirect)
                    allowed_loopback = (target.scheme == "http" and target.hostname in {"localhost", "127.0.0.1"}
                                        and target.port and target.path == "/callback" and not target.username
                                        and not target.query and not target.fragment)
                    allowed_vendor = (target.scheme == "https" and target.netloc in CLAUDE_HOSTS
                                      and target.path == "/oauth/code/callback" and not target.query
                                      and not target.fragment)
                    if not (allowed_loopback or allowed_vendor):
                        continue
                return candidate
        except ValueError:
            continue
    return None


@dataclass
class Login:
    provider: str
    session_id: str | None = field(default_factory=lambda: f"login_{uuid4().hex}")
    status: str = "pending"
    verification_url: str | None = None
    user_code: str | None = None
    updated_at: str = field(default_factory=lambda: now().isoformat())
    ready: Event = field(default_factory=Event)
    process: subprocess.Popen | None = None

    def response(self, connected: bool) -> dict:
        return {"session_id": self.session_id, "provider": self.provider, "status": self.status,
                "connected": connected, "login_method": METHODS[self.provider],
                "verification_url": self.verification_url if self.status == "pending" else None,
                "user_code": self.user_code if self.status == "pending" and self.verification_url else None,
                "instructions": INSTRUCTIONS[self.status], "updated_at": self.updated_at}

    def update(self, status: str):
        self.status = status
        self.updated_at = now().isoformat()
        self.ready.set()


class Connectors:
    def __init__(self, data_root: Path):
        configured = os.getenv("TEAMSYNC_CLI_PROFILES_DIR")
        self.root = (Path(configured).expanduser() if configured else data_root / ".teamsync_profiles").resolve()
        for name in ("workspace", ".ai_internal", ".teamsync_auth"):
            protected = data_root / name
            if any(self.root.is_relative_to(path) or path.is_relative_to(self.root)
                   for path in {protected, protected.resolve()}):
                raise ValueError("CLI profiles require a separate storage directory.")
        self.sessions: dict[tuple[str, str], Login] = {}
        self.locks = defaultdict(RLock)

    def connected(self, profile: Path, provider: str) -> bool:
        if provider not in CREDENTIALS:
            return False
        file = guarded_path(profile, [CREDENTIALS[provider]])
        return file.is_file() and file.stat().st_size > 0

    def status(self, user: str, provider: str) -> dict:
        key = user, provider
        with self.locks[key]:
            profile = cli_profile(self.root, f"user:{user}", provider)
            connected = self.connected(profile, provider)
            login = self.sessions.get(key)
            if login is None or (login.status == "connected" and not connected):
                login = Login(provider, session_id=None, status="connected" if connected else "idle")
            return login.response(connected)

    def list(self, user: str) -> dict:
        entries = []
        for provider, (label, _) in HELPERS.items():
            detected = CliAdapter(provider).executable() is not None
            login = self.status(user, provider)
            connected = login["connected"]
            if provider not in COMMANDS:
                detail = "로컬 PC 브리지 사용 권장"
            elif connected:
                detail = "서버 격리 프로필 연결됨"
            else:
                detail = "서버 격리 프로필 미연결"
            entries.append({"provider": provider, "label": label, "cli_detected": detected, "connected": connected,
                            "login_supported": provider in COMMANDS, "login_method": METHODS[provider],
                            "status_detail": detail, "active_login": login if login["status"] == "pending" else None})
        return {"user_id": user, "profiles_isolated": True, "connectors": entries}

    def start(self, user: str, provider: str) -> dict:
        if provider not in COMMANDS:
            raise HTTPException(400, "Use the Local PC Bridge for this provider.")
        key = user, provider
        with self.locks[key]:
            login = self.sessions.get(key)
            if login is None or login.status != "pending":
                executable = CliAdapter(provider).executable()
                launcher = CliAdapter.launcher() or bundled_launcher()
                if not executable or (os.name == "nt" and not launcher):
                    raise HTTPException(503, "The selected CLI is unavailable.")
                profile = cli_profile(self.root, f"user:{user}", provider)
                if self.connected(profile, provider):
                    return self.status(user, provider)
                prepare_private_directory(profile)
                if provider == "codex_cli":
                    # Keep device credentials in the isolated directory and out of the OS keyring.
                    config = guarded_path(profile, ["config.toml"])
                    if not config.exists():
                        config.write_text('cli_auth_credentials_store = "file"\n', encoding="utf-8")
                login = Login(provider)
                workdir = TemporaryDirectory(prefix="teamsync-connector-")
                try:
                    args = [executable[1], *COMMANDS[provider]]
                    if os.name == "nt":
                        args = [launcher, f"user:{user}", *args]
                        env = {**os.environ, "TEAMSYNC_CLI_PROFILES_DIR": str(self.root)}
                    else:
                        env = isolated_cli_environment(profile, executable[1])
                    login.process = subprocess.Popen(
                        args, env=env, cwd=workdir.name, stdin=subprocess.DEVNULL,
                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=os.name != "nt",
                    )
                except OSError:
                    workdir.cleanup()
                    raise HTTPException(503, "The selected CLI could not start login.") from None
                self.sessions[key] = login
                Thread(target=self.monitor, args=(key, profile, login, workdir), daemon=True).start()
        login.ready.wait(0.75)
        return self.status(user, provider)

    def read_output(self, key: tuple[str, str], login: Login):
        with login.process.stdout as output:
            for raw in iter(lambda: output.readline(8192), b""):
                line = ANSI.sub("", raw.decode("utf-8", errors="replace"))
                url = login_url(login.provider, line)
                code = CODE.search(line) if login.provider == "codex_cli" else None
                with self.locks[key]:
                    if login.status != "pending":
                        continue
                    if url and not login.verification_url:
                        login.verification_url = url
                        login.updated_at = now().isoformat()
                    if code and not login.user_code and login.verification_url:
                        login.user_code = code[1]
                        login.updated_at = now().isoformat()
                    if login.verification_url and (login.provider != "codex_cli" or login.user_code):
                        login.ready.set()

    @staticmethod
    def kill(process: subprocess.Popen):
        try:
            if os.name == "nt":
                process.kill()
            else:
                os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait(timeout=5)

    def monitor(self, key, profile, login, workdir):
        reader = Thread(target=self.read_output, args=(key, login), daemon=True)
        reader.start()
        try:
            try:
                result = login.process.wait(timeout=LOGIN_TIMEOUT)
                reader.join(timeout=0.5)
                with self.locks[key]:
                    if login.status == "pending":
                        login.update("connected" if result == 0 and self.connected(profile, key[1]) else "failed")
            except subprocess.TimeoutExpired:
                with self.locks[key]:
                    if login.status == "pending":
                        self.kill(login.process)
                        login.update("expired")
        except (HTTPException, OSError, subprocess.SubprocessError):
            with self.locks[key]:
                if login.status == "pending":
                    login.update("failed")
        finally:
            workdir.cleanup()

    def disconnect(self, user: str, provider: str) -> dict:
        key = user, provider
        with self.locks[key]:
            profile = cli_profile(self.root, f"user:{user}", provider)
            login = self.sessions.get(key)
            if login and login.status == "pending":
                self.kill(login.process)
                login.update("cancelled")
            if profile.exists():
                shutil.rmtree(profile)
            self.sessions.pop(key, None)
        return {"provider": provider, "disconnected": True, "connected": False}

    def shutdown(self):
        for key, login in list(self.sessions.items()):
            with self.locks[key]:
                if login.status == "pending":
                    self.kill(login.process)
                    login.update("cancelled")
