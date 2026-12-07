import json
import os
import re
import stat
import tempfile
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path, PureWindowsPath
from threading import RLock

from fastapi import HTTPException

from .schemas import TEAM_ID_PATTERN


HISTORY_FILE = ".chat_history.jsonl"
DEFAULT_TEAM = "default"
INTERNAL_TEXT = re.compile(
    r"(?i)\.(?:ai_internal|teamsync_auth|teamsync_profiles)(?:[/\\][^\s\"'`<>]*)?|ai_internal_delta|"
    r"(?:team|(?:teams|users)[/\\][a-z0-9_-]+)[/\\]\d{4}-\d{2}-\d{2}[/\\]v\d+"
    r"(?:[/\\][^\s\"'`<>]*)?"
)


def now() -> datetime:
    return datetime.now().astimezone()


def human_text(value: str) -> str:
    return INTERNAL_TEXT.sub("[private storage]", value)


def json_bytes(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, allow_nan=False).encode("utf-8") + b"\n"


def json_lines(records: list[dict]) -> bytes:
    return b"".join(json_bytes(record) for record in records)


def read_lines(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_bytes().splitlines() if line]


def atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".teamsync-", dir=path.parent)
    temporary = Path(name)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


@contextmanager
def replace_files(updates: dict[Path, bytes]):
    """Roll back the human-facing files if the snapshot commit fails."""
    originals = {path: path.read_bytes() if path.exists() else None for path in updates}
    new_directories = set()
    written = []
    try:
        for path, value in updates.items():
            directory = path.parent
            while not directory.exists():
                new_directories.add(directory)
                directory = directory.parent
            atomic_write(path, value)
            written.append(path)
        yield
    except Exception:
        for path in reversed(written):
            original = originals[path]
            if original is None:
                path.unlink(missing_ok=True)
            else:
                atomic_write(path, original)
        for directory in sorted(new_directories, key=lambda path: len(path.parts), reverse=True):
            if directory.is_dir() and not any(directory.iterdir()):
                directory.rmdir()
        raise


def forbidden() -> HTTPException:
    return HTTPException(403, "File path is outside the permitted workspace.")


def team_slug(value: str) -> str:
    if not re.fullmatch(TEAM_ID_PATTERN, value):
        raise HTTPException(422, "Invalid team ID.")
    return value


def scope_parts(user: str | None, team_id: str) -> list[str]:
    if user is not None:
        return ["users", user]
    if team_id == DEFAULT_TEAM:
        return ["team"]
    if PureWindowsPath(team_slug(team_id)).is_reserved():
        raise forbidden()
    return ["teams", team_id]


def guarded_path(root: Path, parts: list[str]) -> Path:
    candidate = root
    for part in parts:
        candidate /= part
        try:
            info = candidate.lstat()
        except FileNotFoundError:
            continue
        if (
            stat.S_ISLNK(info.st_mode)
            or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            or (stat.S_ISREG(info.st_mode) and info.st_nlink > 1)
            or not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode))
        ):
            raise forbidden()
    resolved = candidate.resolve()
    if not resolved.is_relative_to(root) or resolved != candidate:
        raise forbidden()
    return resolved


def prepare_private_directory(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    ignore = guarded_path(path, [".gitignore"])
    if not ignore.exists():
        atomic_write(ignore, b"*\n")


class Workspace:
    def __init__(self, base: Path):
        self.base = base.resolve()
        self.lock = RLock()

    @contextmanager
    def transaction(self):
        """Coordinate requests and Uvicorn workers using the same data directory."""
        with self.lock:
            internal = guarded_path(self.base, [".ai_internal"])
            internal.mkdir(parents=True, exist_ok=True)
            lock_path = guarded_path(internal, ["store.lock"])
            with lock_path.open("a+b") as stream:
                stream.seek(0)
                if os.name == "nt":
                    import msvcrt

                    msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
                    try:
                        yield
                    finally:
                        stream.seek(0)
                        msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(stream, fcntl.LOCK_EX)
                    try:
                        yield
                    finally:
                        fcntl.flock(stream, fcntl.LOCK_UN)

    def root(self, user: str | None, *, team_id: str = DEFAULT_TEAM) -> Path:
        return guarded_path(self.base, ["workspace", *scope_parts(user, team_id)])

    def path(self, user: str | None, path: str, *, team_id: str = DEFAULT_TEAM) -> Path:
        parts = path.split("/")
        if (
            re.search(r'[\\:<>"|?*\x00-\x1f]', path)
            or INTERNAL_TEXT.search(path)
            or parts[0].casefold() in {"workspace", "users", "teams"}
            or any(
                not part or part in {".", ".."} or part.endswith((".", " "))
                or part.casefold() == HISTORY_FILE
                or part.casefold().startswith(".teamsync-")
                or PureWindowsPath(part).is_reserved()
                for part in parts
            )
        ):
            raise forbidden()
        try:
            return guarded_path(self.root(user, team_id=team_id), parts)
        except (NotADirectoryError, RuntimeError, ValueError):
            raise forbidden() from None

    def history_path(self, user: str | None, *, team_id: str = DEFAULT_TEAM) -> Path:
        return guarded_path(self.root(user, team_id=team_id), [HISTORY_FILE])

    def read(self, user: str | None, path: str, *, team_id: str = DEFAULT_TEAM) -> tuple[Path, str]:
        target = self.path(user, path, team_id=team_id)
        if not target.is_file():
            raise HTTPException(404, "File not found.")
        try:
            return target, target.read_bytes().decode("utf-8")
        except UnicodeDecodeError:
            raise HTTPException(415, "File is not UTF-8 text.") from None

    def write(self, user: str | None, path: str, content: str, *, team_id: str = DEFAULT_TEAM) -> str:
        target = self.path(user, path, team_id=team_id)
        if target.is_dir():
            raise HTTPException(409, "A directory already uses this path.")
        atomic_write(target, content.encode("utf-8"))
        return self.updated_at(target)

    @staticmethod
    def updated_at(target: Path) -> str:
        return datetime.fromtimestamp(target.stat().st_mtime).astimezone().isoformat()

    def list(self, user: str | None, *, team_id: str = DEFAULT_TEAM) -> list[dict]:
        root = self.root(user, team_id=team_id)
        entries = []
        for folder, dirs, files in os.walk(root):
            dirs[:] = [name for name in dirs if self._visible(user, root, folder, name, team_id)]
            for name in dirs + files:
                candidate = self._visible(user, root, folder, name, team_id)
                if candidate is None:
                    continue
                is_dir = candidate.is_dir()
                entries.append({
                    "path": candidate.relative_to(root).as_posix(),
                    "name": candidate.name,
                    "size": 0 if is_dir else candidate.stat().st_size,
                    "updated_at": self.updated_at(candidate),
                    "is_dir": is_dir,
                })
        return sorted(entries, key=lambda entry: entry["path"])

    def _visible(self, user: str | None, root: Path, folder: str, name: str, team_id: str) -> Path | None:
        relative = (Path(folder) / name).relative_to(root).as_posix()
        try:
            return self.path(user, relative, team_id=team_id)
        except HTTPException:
            return None
