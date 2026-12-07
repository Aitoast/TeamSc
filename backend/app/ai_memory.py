import json
import re
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory

from .conflicts import build_radar, radar_sections
from .storage import DEFAULT_TEAM, atomic_write, guarded_path, json_bytes, json_lines, read_lines, scope_parts


@dataclass(frozen=True)
class Snapshot:
    ref: dict
    directory: Path

    def json(self, name: str):
        return json.loads(guarded_path(self.directory, [name]).read_bytes())

    def optional_json(self, name: str):
        try:
            return self.json(name)
        except FileNotFoundError:
            return None

    def lines(self, name: str) -> list[dict]:
        return read_lines(guarded_path(self.directory, [name]))


class Memory:
    def __init__(self, base: Path):
        self.base = base

    def root(self, user: str | None, *, team_id: str = DEFAULT_TEAM) -> Path:
        return guarded_path(self.base, [".ai_internal", *scope_parts(user, team_id)])

    def latest(self, user: str | None = None, *, team_id: str = DEFAULT_TEAM) -> Snapshot | None:
        root = self.root(user, team_id=team_id)
        pointer = guarded_path(root, ["LATEST.json"])
        if not pointer.exists():
            return None
        ref = json.loads(pointer.read_bytes())
        date, version = ref["date"], ref["version"]
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date) or type(version) is not int or version < 1:
            raise ValueError("Invalid snapshot reference")
        return Snapshot(ref, guarded_path(root, [date, f"v{version}"]))

    def commit(self, user: str | None, timestamp: datetime, event: str, records: dict, *,
               team_id: str = DEFAULT_TEAM) -> Snapshot:
        """Publish a complete immutable snapshot, then atomically switch its pointer."""
        root = self.root(user, team_id=team_id)
        previous = self.latest(user, team_id=team_id)
        date = timestamp.date().isoformat()
        day = guarded_path(root, [date])
        day.mkdir(parents=True, exist_ok=True)
        versions = [int(entry.name[1:]) for entry in day.iterdir()
                    if re.fullmatch(r"v[1-9]\d*", entry.name)]
        version = max(versions, default=0) + 1
        ref = {"date": date, "version": version}
        destination = guarded_path(day, [f"v{version}"])
        pointer = guarded_path(root, ["LATEST.json"])
        manifest = {
            **ref,
            "parent": previous.ref if previous else None,
            "event": event,
            "created_at": timestamp.isoformat(),
        }
        with TemporaryDirectory(prefix=".snapshot-", dir=day) as directory:
            staged = Path(directory) / "snapshot"
            staged.mkdir()
            for name, contents in {**records, "manifest.json": manifest}.items():
                encoded = json_lines(contents) if name.endswith(".jsonl") else json_bytes(contents)
                atomic_write(staged / name, encoded)
            staged.rename(destination)
            try:
                atomic_write(pointer, json_bytes(ref))
            except Exception:
                destination.rename(staged)
                raise
        return Snapshot(ref, destination)


def catchup(state: dict, publications: list[dict], timestamp: datetime | None) -> dict:
    recent = publications[-10:][::-1]
    decision_lines = [f"- {decision}" for decision in state["decisions"]]
    result_lines = [f"- **{item['title']}**\n\n  {item['summary_markdown']}" for item in recent]
    task_lines = [f"- {task['title']} ({task['owner']}, {task['status']})"
                  for task in state["open_tasks"]]
    sections = [state["latest_summary"]] if state["latest_summary"] else []
    for heading, lines in [("팀 결정 사항", decision_lines), ("최근 공유 결과", result_lines),
                           ("진행 중인 작업", task_lines)]:
        if lines:
            sections.append(f"### {heading}\n" + "\n".join(lines))
    return {
        "updated_at": timestamp.isoformat() if timestamp else None,
        "has_updates": timestamp is not None,
        "headline": recent[0]["title"] if recent else "팀 진행 상황",
        "summary_markdown": "\n\n".join(sections),
        "decisions": state["decisions"],
        "open_tasks": state["open_tasks"],
        "recent_publications": recent,
        "active_providers_seen": state["active_providers_seen"],
    }


def empty_team_state() -> dict:
    return {"decisions": [], "open_tasks": [], "active_providers_seen": [],
            "latest_summary": "", "latest_delta": {}}


def team_records(state: dict, publications: list[dict], timestamp: datetime, *,
                 previous: Snapshot | None = None, team_id: str = DEFAULT_TEAM,
                 commits: list[dict] | None = None, wip: dict | None = None) -> dict:
    brief = catchup(state, [item["publication"] for item in publications], timestamp)
    records = {"state.json": state, "published_results.jsonl": publications, "catchup_brief.json": brief}
    if commits is None and previous is not None:
        commits = previous.lines("commits.jsonl")
    if commits:
        radar = build_radar(team_id, commits, commits[-1]["recorded_at"])
        records.update({"commits.jsonl": commits, "conflict_radar.json": radar})
        brief["summary_markdown"] = "\n\n".join(filter(None, [
            brief["summary_markdown"], *radar_sections(radar, include_files=True),
        ]))
    if wip is None and previous is not None:
        wip = previous.optional_json("wip_leases.json")
    if wip is not None:
        records["wip_leases.json"] = wip
    return records
