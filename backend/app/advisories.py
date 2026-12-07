import hashlib
import re
from datetime import datetime, timedelta
from pathlib import PurePosixPath
from typing import TYPE_CHECKING

from fastapi import HTTPException

from backend.cli.sanitizer import boundary_interface, boundary_note, is_contract, safe_repo_path

from .storage import human_text

if TYPE_CHECKING:
    from .ai_memory import Snapshot
    from .schemas import WipRequest


def target_paths(values: list[str]) -> list[str]:
    if any(not safe_repo_path(value) for value in values):
        raise HTTPException(403, "Target file path is outside the permitted repository.")
    return list(dict.fromkeys(values))


def lease_state(snapshot: "Snapshot | None") -> dict:
    return (snapshot.optional_json("wip_leases.json") if snapshot else None) or {"updated_at": None, "leases": []}


def active_leases(state: dict, timestamp: datetime) -> list[dict]:
    return [lease for lease in state["leases"] if datetime.fromisoformat(lease["expires_at"]) > timestamp]


def declare_lease(body: "WipRequest", paths: list[str], user: str, name: str, now: datetime) -> dict | None:
    if not paths:
        return None
    return {"user_id": user, "user_name": human_text(name), "branch": boundary_note(body.branch),
            "target_files": paths, "cautions": list(dict.fromkeys(filter(None, map(boundary_note, body.cautions)))),
            "updated_at": now.isoformat(),
            "expires_at": (now + timedelta(minutes=min(1440, max(5, body.expires_minutes)))).isoformat()}


def matching_paths(targets: list[str], changed: list[str]):
    exact = set(changed)
    directories = {PurePosixPath(path).parent for path in changed}
    contracts = any(map(is_contract, changed))
    for path in targets:
        if path in exact:
            yield path, True
        elif PurePosixPath(path).parent in directories or (contracts and is_contract(path)):
            yield path, False


def advisory(kind: str, path: str, author: str, branch: str, severity: str,
             summary: str, cautions: list[str], recommendation: str) -> dict:
    key = f"{kind}\0{path}\0{author}\0{branch}".encode()
    return {"id": f"adv_{hashlib.sha256(key).hexdigest()[:12]}", "severity": severity, "kind": kind,
            "path": path, "authors": [author], "branches": [branch], "summary": summary, "cautions": cautions,
            "recommendation": recommendation}


def lease_overlaps(paths: list[str], leases: list[dict], caller: str) -> list[dict]:
    return [
        advisory("wip_overlap", path, lease["user_id"], lease["branch"], "high" if exact else "medium",
                 f"{lease['user_name']}({lease['branch']})님이 {path}의 {'동일 파일' if exact else '인접 영역'}에서 작업 중입니다.",
                 lease["cautions"], "편집 전 팀원과 작업 범위를 조율하세요.")
        for lease in leases if lease["user_id"] != caller
        for path, exact in matching_paths(paths, lease["target_files"])
    ]


def check_advisories(team_id: str, caller: str, paths: list[str], leases: list[dict],
                     radar: dict, timestamp: datetime) -> dict:
    result = lease_overlaps(paths, leases, caller)
    related = []
    matched_commits = {}
    for commit in radar["recent_commits"]:
        if commit["author_id"] == caller:
            continue
        changed = [path for path in commit["touched_files"] if safe_repo_path(path)]
        matched = [path for path, _ in matching_paths(paths, changed)]
        branch = boundary_note(commit["branch"])
        matched_commits[commit["commit_sha"], commit["author_id"], commit["branch"]] = matched
        for path in matched:
            result.append(advisory("commit_overlap", path, commit["author_id"], branch, "medium",
                                   f"{commit['author_id']}님의 최근 커밋과 {path} 작업 범위가 겹칩니다.", [],
                                   "편집 전 최신 커밋을 반영하고 변경 범위를 확인하세요."))
    for change in radar["interface_changes"]:
        if change["author_id"] == caller:
            continue
        summary = boundary_interface(change["summary"])
        if not summary:
            continue
        key = (change["commit_sha"], change["author_id"], change["branch"])
        tokens = set(re.findall(r"[a-z0-9_]+", summary.casefold()))
        matched = matched_commits.get(key) or [
            path for path in paths if is_contract(path) or (
                len(PurePosixPath(path).stem) > 2 and PurePosixPath(path).stem.casefold() in tokens)
        ]
        if matched:
            branch = boundary_note(change["branch"])
            related.append({**change, "summary": summary, "branch": branch})
            result.append(advisory("interface_change", matched[0], change["author_id"], branch, "medium",
                                   f"{matched[0]}에 관련된 팀 인터페이스 변경이 있습니다.", [],
                                   "변경된 계약과 기존 호출부의 호환성을 확인하세요."))
    result = list({item["id"]: item for item in reversed(result)}.values())[::-1]
    result.sort(key=lambda item: item["severity"] != "high")
    risk = result[0]["severity"] if result else "none"
    lines = [f"### TeamSync 작업 전 주의사항 (위험도: {risk.upper()})"]
    for item in result[:8]:
        lines.append(f"- [{item['severity']}] {item['summary']} {item['recommendation']}")
        lines.extend(f"  - {note}" for note in item["cautions"][:2])
    lines.extend(f"- 인터페이스 변경: {item['summary']}" for item in related[:5])
    if not result:
        lines.append("- 관련 팀 작업 경고가 없습니다.")
    return {"team_id": team_id, "checked_at": timestamp.isoformat(), "risk_level": risk,
            "safe_to_proceed": risk != "high", "advisories": result,
            "relevant_interface_changes": related, "prompt_injection_markdown": human_text("\n".join(lines))}


def lease_markdown(leases: list[dict]) -> str:
    lines = []
    for lease in leases:
        paths = ", ".join(lease["target_files"])
        lines.append(f"- {lease['user_name']} ({lease['branch']}) · {paths} · {lease['expires_at']}")
        lines.extend(f"  - {note}" for note in lease["cautions"])
    return human_text("## 진행 중인 팀 작업 및 주의사항\n" + "\n".join(lines) + "\n") if lines else ""
