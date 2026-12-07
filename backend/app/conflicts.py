import hashlib
import re
from collections import defaultdict
from pathlib import PurePosixPath
from typing import TYPE_CHECKING
from uuid import uuid4

from fastapi import HTTPException
from pydantic import BaseModel, Field, ValidationError

from .schemas import CommitReportRequest
from .storage import INTERNAL_TEXT, human_text

if TYPE_CHECKING:
    from .ai_memory import Snapshot


RECENT_LIMIT = 20
INTERFACE_ROUTE = re.compile(r"\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(/[^\s`?'\"]+)", re.IGNORECASE)


class GitHubAuthor(BaseModel):
    name: str | None = None
    username: str | None = None


class GitHubCommit(BaseModel):
    id: str
    message: str
    author: GitHubAuthor | None = None
    added: list[str] = Field(default_factory=list)
    modified: list[str] = Field(default_factory=list)
    removed: list[str] = Field(default_factory=list)


class GitHubPush(BaseModel):
    ref: str
    commits: list[GitHubCommit]


def github_reports(payload: bytes) -> list[tuple[CommitReportRequest, str, str]]:
    try:
        push = GitHubPush.model_validate_json(payload)
        reports = []
        for commit in push.commits:
            author = commit.author or GitHubAuthor()
            name = (author.name or "").strip()
            if "@" in name:
                name = ""
            login = (author.username or "").strip().lower()
            author_id = login if re.fullmatch(r"[a-z0-9][a-z0-9-]*", login) else ""
            if not author_id:
                author_id = f"github_{hashlib.sha256(name.casefold().encode('utf-8')).hexdigest()[:12]}" if name else "github"
            report = CommitReportRequest(
                commit_sha=commit.id, branch=push.ref.removeprefix("refs/heads/"),
                message=commit.message or "(no subject)", touched_files=[*commit.added, *commit.modified, *commit.removed],
            )
            reports.append((report, author_id, name or author_id))
        return reports
    except ValidationError:
        raise HTTPException(422, "Invalid GitHub push payload.") from None


def touched_path(path: str) -> str:
    parts = path.casefold().split("/")
    if (re.search(r"[\\:\x00-\x1f\x7f]", path) or INTERNAL_TEXT.search(path)
            or any(part in {"", ".", "..", ".git", ".chat_history.jsonl"} or part.startswith(".teamsync")
                   for part in parts)
            or parts[:2] == ["workspace", "users"]):
        raise HTTPException(403, "Commit contains a file path outside the permitted scope.")
    return path


def commit_record(report: CommitReportRequest, author_id: str, author_name: str, timestamp: str) -> dict:
    return {
        "id": f"cmt_{uuid4().hex[:8]}",
        "commit_sha": report.commit_sha.lower(),
        "author_id": human_text(author_id),
        "author_name": human_text(author_name),
        "branch": human_text(report.branch),
        "message": human_text(report.message.split("\n", 1)[0].rstrip("\r")),
        "touched_files": list(dict.fromkeys(touched_path(path) for path in report.touched_files)),
        "interface_changes": [human_text(change) for change in report.interface_changes],
        "summary": human_text(report.summary),
        "recorded_at": timestamp,
    }


def identity(commit: dict) -> tuple[str, str, str]:
    return commit["commit_sha"], commit["branch"], commit["author_id"]


def build_radar(team_id: str, commits: list[dict], updated_at: str | None) -> dict:
    recent = commits[-RECENT_LIMIT:][::-1]
    files = defaultdict(list)
    directories = defaultdict(list)
    interfaces = defaultdict(list)
    interface_labels = {}
    interface_changes = []

    for commit in recent:
        paths = commit["touched_files"]
        for path in paths:
            files[path].append(commit)
            directory = PurePosixPath(path).parent.as_posix()
            directories[directory].append((path, commit))
            if path.startswith("contracts/") and directory != "contracts":
                directories["contracts"].append((path, commit))
        seen_interfaces = set()
        for change in commit["interface_changes"]:
            interface_changes.append({"summary": change, **{
                key: commit[key] for key in ("author_id", "branch", "commit_sha", "recorded_at")
            }})
            routes = INTERFACE_ROUTE.findall(change)
            if routes:
                for method, path in routes:
                    route = f"{method.upper()} {path.rstrip('.,;:)]')}"
                    interface_labels.setdefault(("route", route), route)
                    seen_interfaces.add(("route", route))
            elif label := " ".join(change.split()):
                key = ("description", label.casefold())
                interface_labels.setdefault(key, label)
                seen_interfaces.add(key)
        for key in sorted(seen_interfaces):
            interfaces[key].append(commit)

    def participants(entries):
        return (sorted({entry["author_id"] for entry in entries}),
                sorted({entry["branch"] for entry in entries}))

    alerts = []
    medium_paths = set()

    def alert(severity, path, entries, reason):
        authors, branches = participants(entries)
        key = f"{severity}\0{path}".encode("utf-8")
        alerts.append({
            "id": f"cfl_{hashlib.sha256(key).hexdigest()[:12]}",
            "severity": severity, "path": path, "authors": authors, "branches": branches,
            "summary": f"{', '.join(authors)} 작성자가 {path}에서 {reason}",
            "recommendation": "작업 전 최신 변경사항을 반영하고 변경된 인터페이스를 확인하세요.",
            "detected_at": entries[0]["recorded_at"],
        })

    for path, entries in files.items():
        if len({entry["author_id"] for entry in entries}) > 1:
            alert("high", path, entries, "동일 파일을 최근 수정했습니다.")
    for directory, items in directories.items():
        entries = [entry for _, entry in items]
        paths = {path for path, _ in items}
        if len(paths) > 1 and len({entry["author_id"] for entry in entries}) > 1:
            medium_paths.update(paths)
            alert("medium", f"{directory}/" if directory != "." else "./", entries,
                  "같은 디렉터리 또는 계약 영역을 최근 수정했습니다.")
    for key, entries in interfaces.items():
        if len({entry["author_id"] for entry in entries}) > 1:
            medium_paths.update(path for entry in entries for path in entry["touched_files"])
            alert("medium", interface_labels[key], entries, "같은 인터페이스 변경을 보고했습니다.")

    active_areas = []
    for path, entries in files.items():
        authors, branches = participants(entries)
        latest = entries[0]
        risk = "high" if len(authors) > 1 else "medium" if path in medium_paths else "none"
        active_areas.append({
            "path": path, "authors": authors, "branches": branches,
            "last_commit_sha": latest["commit_sha"], "last_summary": latest["summary"] or latest["message"],
            "overlap_risk": risk, "updated_at": latest["recorded_at"],
        })
    return {"team_id": team_id, "updated_at": updated_at, "recent_commits": recent,
            "active_areas": active_areas, "conflicts": alerts, "interface_changes": interface_changes}


def conflict_radar(snapshot: "Snapshot | None", team_id: str) -> dict:
    stored = snapshot.optional_json("conflict_radar.json") if snapshot else None
    if stored is not None:
        return stored
    commits = snapshot.lines("commits.jsonl") if snapshot else []
    return build_radar(team_id, commits, commits[-1]["recorded_at"] if commits else None)


def radar_sections(radar: dict, *, include_files: bool = False) -> list[str]:
    conflicts = [f"- [{item['severity']}] {item['summary']} {item['recommendation']}"
                 for item in radar["conflicts"]]
    files = [f"- {item['path']} ({', '.join(item['authors'])}, {item['overlap_risk']})"
             for item in radar["active_areas"]] if include_files else []
    changes = [f"- {item['summary']} ({item['author_id']})" for item in radar["interface_changes"]]
    return [human_text(f"## {heading}\n" + "\n".join(lines))
            for heading, lines in (("충돌 주의 영역", conflicts), ("최근 작업 파일", files),
                                   ("인터페이스 변경", changes)) if lines]


def live_context(team_id: str, team_name: str, snapshot: "Snapshot | None") -> dict:
    radar = conflict_radar(snapshot, team_id)
    brief = snapshot.json("catchup_brief.json") if snapshot else {}
    sections = [f"# TeamSync Live Context ({team_name})"]
    if brief.get("decisions"):
        sections.append("## 팀 결정 사항\n" + "\n".join(f"- {line}" for line in brief["decisions"]))
    if brief.get("recent_publications"):
        sections.append("## 최근 공유 결과\n" + "\n".join(
            f"- **{item['title']}**\n\n  {item['summary_markdown']}" for item in brief["recent_publications"]))
    sections.extend(radar_sections(radar, include_files=True))
    tag = f"{snapshot.ref['date']}/v{snapshot.ref['version']}" if snapshot else None
    return {"team_id": team_id, "team_name": team_name, "version_tag": tag,
            "updated_at": brief.get("updated_at"), "conflict_count": len(radar["conflicts"]),
            "active_file_count": len(radar["active_areas"]), "markdown": human_text("\n\n".join(sections) + "\n")}
