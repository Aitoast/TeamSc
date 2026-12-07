import argparse
import json
import math
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


DEFAULT_OUT = Path(".teamsync/TEAM_LIVE_CONTEXT.md")
DEFAULT_INTERVAL = 60
HTTP_TIMEOUT = 10


class SyncError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def api_request(server: str, endpoint: str, *, token: str | None = None, user: str | None = None,
                team: str = "default", body: dict | None = None) -> dict:
    try:
        url = urlsplit(server)
        if (url.scheme not in {"http", "https"} or not url.hostname or url.username is not None
                or url.query or url.fragment):
            raise ValueError
        headers = {"Accept": "application/json", "X-Team-Id": team}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        elif user:
            headers["X-User-Id"] = user
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        request = Request(server.rstrip("/") + endpoint, data=data, headers=headers)
        with build_opener(NoRedirect()).open(request, timeout=HTTP_TIMEOUT) as response:
            payload = json.load(response)
        if not isinstance(payload, dict):
            raise ValueError
        return payload
    except HTTPError as error:
        error.close()
        raise SyncError(f"Server returned HTTP {error.code}.") from None
    except (URLError, ValueError, OSError, UnicodeError):
        raise SyncError("Unable to read a TeamSync response.") from None


def write_context(destination: Path, markdown: str) -> None:
    destination = destination.expanduser().absolute()
    protected = {".git", ".ai_internal", ".teamsync_auth", ".teamsync_profiles"}
    if (destination.resolve() != destination
            or any(part.casefold() in protected for part in destination.parts)):
        raise SyncError("The local context output path is unsafe.")
    destination.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=".context-", dir=destination.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(markdown)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, destination)
    finally:
        Path(temporary).unlink(missing_ok=True)


def pull_context(server: str, destination: Path, *, token: str | None = None, user: str | None = None,
                 team: str = "default") -> dict:
    result = api_request(server, "/api/team/live-context", token=token, user=user, team=team)
    version = result.get("version_tag")
    if (result.get("team_id") != team or not isinstance(result.get("markdown"), str)
            or (version is not None and not isinstance(version, str))):
        raise SyncError("Invalid TeamSync live context.")
    try:
        write_context(destination, result["markdown"])
    except (OSError, RuntimeError, ValueError):
        raise SyncError("Unable to save the local team context.") from None
    return result


def git(repo: Path, *args: str) -> str:
    try:
        return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True,
                              encoding="utf-8").stdout
    except (OSError, subprocess.CalledProcessError, UnicodeError):
        raise SyncError("Unable to read metadata from the local Git repository.") from None


def head_report(repo: Path, summary: str, interfaces: list[str],
                commit_sha: str = "HEAD", branch: str | None = None) -> dict:
    metadata = git(repo, "show", "--no-patch", "--no-notes", "--no-show-signature", "--encoding=UTF-8",
                   "--format=%H%x00%s", "--end-of-options", commit_sha)
    sha, subject = metadata.rstrip("\r\n").split("\0", 1)
    changed = git(repo, "diff-tree", "--root", "-m", "--no-commit-id", "--name-only",
                  "--no-renames", "-r", "-z", sha)
    return {
        "commit_sha": sha,
        "branch": branch or git(repo, "branch", "--show-current").strip() or "HEAD",
        "message": subject or "(no subject)",
        "touched_files": list(dict.fromkeys(path for path in changed.split("\0") if path)),
        "interface_changes": interfaces,
        "summary": summary,
        "provider": "mock",
    }


def positive_interval(value: str) -> float:
    interval = float(value)
    if not math.isfinite(interval) or interval <= 0:
        raise ValueError("Interval must be positive and finite.")
    return interval


def main(argv: list[str] | None = None) -> int:
    connection = argparse.ArgumentParser(add_help=False, argument_default=argparse.SUPPRESS)
    for option in ("server", "token", "user", "team"):
        connection.add_argument(f"--{option}")
    connection.add_argument("--repo", type=Path)
    parser = argparse.ArgumentParser(description="Sync Git metadata and TeamSync live context.", parents=[connection])
    commands = parser.add_subparsers(dest="command", required=True)
    push = commands.add_parser("push-commit", parents=[connection])
    push.add_argument("--interface", action="append", default=[])
    push.add_argument("--summary", default="")
    push.add_argument("--commit-sha", default="HEAD", help=argparse.SUPPRESS)
    push.add_argument("--branch", help=argparse.SUPPRESS)
    pull = commands.add_parser("pull-context", parents=[connection])
    pull.add_argument("--out", type=Path)
    pull.add_argument("--watch", action="store_true")
    pull.add_argument("--interval", type=positive_interval, default=DEFAULT_INTERVAL)
    args = parser.parse_args(argv)
    server = getattr(args, "server", os.getenv("TEAMSYNC_SYNC_SERVER") or "http://127.0.0.1:8000")
    token = getattr(args, "token", os.getenv("TEAMSYNC_SYNC_TOKEN"))
    user = getattr(args, "user", os.getenv("TEAMSYNC_SYNC_USER"))
    team = getattr(args, "team", os.getenv("TEAMSYNC_SYNC_TEAM") or "default")
    repo = getattr(args, "repo", Path.cwd()).resolve()
    credentials = {"token": token, "user": user, "team": team}
    try:
        if args.command == "push-commit":
            if not (token or user):
                raise SyncError("Use --token or --user to report a commit.")
            report = head_report(repo, args.summary, args.interface, args.commit_sha, args.branch)
            api_request(server, "/api/team/commits", body=report, **credentials)
            print(f"Synced commit {report['commit_sha']}.")
            return 0
        destination = args.out or (Path(git(repo, "rev-parse", "--show-toplevel").strip()) / DEFAULT_OUT)
        while True:
            try:
                result = pull_context(server, destination, **credentials)
                print(f"Synced live context {result.get('version_tag') or '(initial)'}.", flush=True)
            except SyncError as error:
                if not args.watch:
                    raise
                print(error, file=sys.stderr, flush=True)
            if not args.watch:
                return 0
            time.sleep(args.interval)
    except KeyboardInterrupt:
        return 0
    except SyncError as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
