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

if __package__:
    from .sanitizer import boundary_interface, boundary_note, safe_repo_path, sanitize_diff
else:
    from sanitizer import boundary_interface, boundary_note, safe_repo_path, sanitize_diff


DEFAULT_OUT = Path(".teamsync/TEAM_LIVE_CONTEXT.md")
DEFAULT_INTERVAL = 60
HTTP_TIMEOUT = 10


class SyncError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def api_request(server: str, endpoint: str, *, token: str | None = None, user: str | None = None,
                team: str = "default", body: dict | None = None, timeout: float = HTTP_TIMEOUT) -> dict:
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
        with build_opener(NoRedirect()).open(request, timeout=timeout) as response:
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
        env = os.environ.copy()
        for key in ("TEAMSYNC_SYNC_TOKEN", "TEAMSYNC_AUTH_TOKEN", "TEAMSYNC_BRIDGE_SYNC_TOKEN",
                    "TEAMSYNC_GITHUB_WEBHOOK_SECRET"):
            env.pop(key, None)
        return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True,
                              encoding="utf-8", timeout=10, env=env).stdout
    except (OSError, subprocess.SubprocessError, UnicodeError):
        raise SyncError("Unable to read metadata from the local Git repository.") from None


def head_report(repo: Path, summary: str, interfaces: list[str],
                commit_sha: str = "HEAD", branch: str | None = None) -> dict:
    metadata = git(repo, "show", "--no-patch", "--no-notes", "--no-show-signature", "--encoding=UTF-8",
                   "--format=%H%x00%s", "--end-of-options", commit_sha)
    sha, subject = metadata.rstrip("\r\n").split("\0", 1)
    changed = git(repo, "diff-tree", "--root", "-m", "--no-commit-id", "--name-only",
                  "--no-renames", "-r", "-z", sha)
    patch = git(repo, "diff-tree", "--root", "-m", "--no-commit-id", "--patch", "--unified=0",
                "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "-r", sha)
    boundary = sanitize_diff(patch)
    notes = list(filter(None, [boundary_note(summary)]))
    notes.extend(f"CAUTION: {note}" for note in boundary["cautions"])
    if not notes and boundary["interface_changes"]:
        notes.append(f"Public interface changes recorded for {len(boundary['touched_files'])} touched files.")
    return {
        "commit_sha": sha,
        "branch": branch_name(repo, branch),
        "message": boundary_note(subject) or "Commit boundary report",
        "touched_files": list(dict.fromkeys(path for path in changed.split("\0") if safe_repo_path(path))),
        "interface_changes": list(dict.fromkeys(filter(None, [
            *map(boundary_interface, interfaces), *boundary["interface_changes"],
        ]))),
        "summary": "\n".join(notes),
        "provider": "mock",
    }


def branch_name(repo: Path, branch: str | None = None) -> str:
    return boundary_note(branch or git(repo, "branch", "--show-current").strip()) or "HEAD"


def repo_root(repo: Path) -> Path:
    return Path(git(repo, "rev-parse", "--show-toplevel").strip()).resolve()


def relative_targets(repo: Path, files: list[str], *, cwd: Path | None = None) -> list[str]:
    targets = []
    for value in files:
        path = Path(value)
        try:
            if ".." in value.replace("\\", "/").split("/") or "\x00" in value:
                raise ValueError
            if not path.is_absolute() and not safe_repo_path(path.as_posix()):
                raise ValueError
            absolute = path if path.is_absolute() else (cwd or repo) / path
            label = absolute.resolve().relative_to(repo).as_posix()
            if not safe_repo_path(label):
                raise ValueError
        except (OSError, RuntimeError, ValueError):
            raise SyncError("A target file is outside the permitted repository.") from None
        targets.append(label)
    return list(dict.fromkeys(targets))


def advisory_body(repo: Path, files: list[str], branch: str | None, intent: str, *, cwd: Path | None = None) -> dict:
    return {"target_files": relative_targets(repo, files, cwd=cwd),
            "branch": branch_name(repo, branch), "intent": boundary_note(intent)}


def wip_body(repo: Path, files: list[str], branch: str | None, cautions: list[str], expires: int) -> dict:
    return {"branch": branch_name(repo, branch), "target_files": relative_targets(repo, files),
            "cautions": list(filter(None, map(boundary_note, cautions))), "expires_minutes": expires}


def hook_targets(payload: dict) -> list[str]:
    tool = payload.get("tool_input")
    if not isinstance(tool, dict):
        return []
    paths = [tool.get("file_path")]
    for key in ("paths", "file_paths"):
        if isinstance(tool.get(key), list):
            paths.extend(tool[key])
    return [path for path in paths if isinstance(path, str) and path]


def hook_pre_edit(repo: Path | None, server: str, credentials: dict, *, strict: bool, claude_json: bool) -> int:
    try:
        payload = json.load(sys.stdin)
        if not isinstance(payload, dict):
            raise SyncError("Invalid pre-edit hook event.")
        paths = hook_targets(payload)
        if not paths:
            return 0
        cwd = payload.get("cwd")
        event_dir = (Path(cwd) if isinstance(cwd, str) else (repo or Path.cwd())).resolve()
        root = repo_root(repo or event_dir)
        body = advisory_body(root, paths, None, "", cwd=event_dir)
        response = api_request(server, "/api/team/advisories/check", body=body, timeout=2, **credentials)
        markdown = response["prompt_injection_markdown"]
        if strict and response.get("risk_level") == "high":
            print(markdown, file=sys.stderr)
            return 2
        if claude_json:
            print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "additionalContext": markdown}}))
        else:
            print(markdown)
        return 0
    except (SyncError, ValueError, OSError, KeyError):
        print("TeamSync pre-edit check unavailable.", file=sys.stderr)
        return 2 if strict else 0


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
    declare = commands.add_parser("declare-wip", parents=[connection])
    check = commands.add_parser("check-before-edit", parents=[connection])
    for command in (declare, check):
        command.add_argument("--files", nargs="+", action="extend", default=[])
        command.add_argument("--branch")
    declare.add_argument("--caution", action="append", default=[])
    declare.add_argument("--expires-minutes", type=int, default=120)
    declare.add_argument("--clear", action="store_true")
    check.add_argument("--intent", default="")
    check.add_argument("--fail-on-high", action="store_true")
    hook = commands.add_parser("hook-pre-edit", parents=[connection])
    hook.add_argument("--strict", action="store_true")
    hook.add_argument("--claude-json", action="store_true")
    args = parser.parse_args(argv)
    server = getattr(args, "server", os.getenv("TEAMSYNC_SYNC_SERVER") or os.getenv("TEAMSYNC_SERVER_URL") or "http://127.0.0.1:8000")
    token = getattr(args, "token", os.getenv("TEAMSYNC_SYNC_TOKEN") or os.getenv("TEAMSYNC_AUTH_TOKEN"))
    user = getattr(args, "user", os.getenv("TEAMSYNC_SYNC_USER") or os.getenv("TEAMSYNC_USER_ID"))
    team = getattr(args, "team", os.getenv("TEAMSYNC_SYNC_TEAM") or os.getenv("TEAMSYNC_TEAM_ID") or "default")
    configured_root = os.getenv("TEAMSYNC_REPO_ROOT")
    repo = getattr(args, "repo", Path(configured_root) if configured_root else None)
    credentials = {"token": token, "user": user, "team": team}
    try:
        if args.command == "hook-pre-edit":
            return hook_pre_edit(repo, server, credentials, strict=args.strict, claude_json=args.claude_json)
        repo = (repo or Path.cwd()).resolve()
        if args.command == "push-commit":
            if not (token or user):
                raise SyncError("Use --token or --user to report a commit.")
            report = head_report(repo, args.summary, args.interface, args.commit_sha, args.branch)
            api_request(server, "/api/team/commits", body=report, **credentials)
            print(f"Synced commit {report['commit_sha']}.")
            return 0
        if args.command in {"declare-wip", "check-before-edit"}:
            if not args.files and not getattr(args, "clear", False):
                raise SyncError("Supply --files, or use --clear to remove your WIP lease.")
            root = repo_root(repo)
            if args.command == "declare-wip":
                body = wip_body(root, [] if args.clear else args.files, args.branch, args.caution, args.expires_minutes)
                response = api_request(server, "/api/team/wip", body=body, **credentials)
                print(json.dumps(response, ensure_ascii=False))
                return 0
            body = advisory_body(root, args.files, args.branch, args.intent)
            response = api_request(server, "/api/team/advisories/check", body=body, **credentials)
            print(response["prompt_injection_markdown"])
            return 2 if args.fail_on_high and response.get("risk_level") == "high" else 0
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
