import json
import re
from uuid import uuid4

from fastapi import HTTPException

from .ai_memory import Memory, empty_team_state, team_records
from .providers import ProviderResult
from .storage import DEFAULT_TEAM, Workspace, atomic_write, guarded_path, human_text, json_bytes, now, replace_files


def add_provider(state: dict, provider: str) -> None:
    if provider not in state["active_providers_seen"]:
        state["active_providers_seen"].append(provider)


def load_team(snapshot) -> tuple[dict, list[dict]]:
    if snapshot is None:
        return empty_team_state(), []
    return snapshot.json("state.json"), snapshot.lines("published_results.jsonl")


class PublishGate:
    def __init__(self, workspace: Workspace, memory: Memory):
        self.workspace = workspace
        self.memory = memory

    def draft_path(self, user: str, draft_id: str):
        if not re.fullmatch(r"draft_[a-f0-9]{32}", draft_id):
            raise HTTPException(404, "Publication draft not found.")
        return guarded_path(self.memory.root(user), ["drafts", f"{draft_id}.json"])

    def stage(self, user: str, provider: str, title: str, attachments: dict[str, str],
              result: ProviderResult) -> dict:
        draft_id = f"draft_{uuid4().hex}"
        atomic_write(self.draft_path(user, draft_id), json_bytes({
            "provider": provider,
            "attachments": attachments,
            "ai_internal_delta": result.ai_internal_delta,
            "confirmed_team": None,
        }))
        return {"draft_id": draft_id, "suggested_title": title,
                "human_summary_markdown": result.human_output.summary_markdown,
                "key_outcomes": result.human_output.key_outcomes,
                "attached_files": list(attachments), "privacy_checked": True}

    def confirm(self, user: str, author_name: str, request, *, team_id: str = DEFAULT_TEAM) -> dict:
        draft_path = self.draft_path(user, request.draft_id)
        identifier = request.draft_id.replace("draft_", "pub_", 1)
        previous = self.memory.latest(team_id=team_id)
        state, records = load_team(previous)
        for record in records:
            item = record["publication"]
            if item["id"] == identifier and item["author_id"] == user:
                return item
        if not draft_path.is_file():
            raise HTTPException(404, "Publication draft not found.")
        draft = json.loads(draft_path.read_bytes())
        if draft.get("confirmed_team") not in (None, team_id):
            raise HTTPException(404, "Publication draft not found.")
        # Drafts confirmed before multi-team support exist only in the default team's feed.
        if team_id != DEFAULT_TEAM and "confirmed_team" not in draft:
            _, legacy_records = load_team(self.memory.latest())
            if any(record["publication"]["id"] == identifier for record in legacy_records):
                raise HTTPException(404, "Publication draft not found.")
        attachments = {}
        for path in request.attached_files:
            self.workspace.path(user, path)
            if path not in draft["attachments"]:
                raise HTTPException(400, "An attachment was not included in the preview.")
            attachments[f"shared/{user}/{path}"] = draft["attachments"][path]

        timestamp = now()
        publication = {
            "id": identifier, "author_id": user, "author_name": author_name,
            "title": human_text(request.title), "summary_markdown": human_text(request.human_summary_markdown),
            "key_outcomes": [human_text(outcome) for outcome in request.key_outcomes],
            "attached_files": list(attachments), "provider_used": request.provider_used,
            "published_at": timestamp.isoformat(),
        }
        card_name = f"updates/{timestamp:%Y%m%dT%H%M%S%f}_{user}_{identifier[4:]}.md"
        sections = [f"# {publication['title']}", publication["summary_markdown"]]
        if publication["key_outcomes"]:
            sections.append("\n".join(f"- {outcome}" for outcome in publication["key_outcomes"]))
        if attachments:
            sections.append("\n".join(f"- {path}" for path in attachments))
        attachments[card_name] = "\n\n".join(sections) + "\n"
        updates = {self.workspace.path(None, path, team_id=team_id): content.encode("utf-8")
                   for path, content in attachments.items()}
        updates[draft_path] = json_bytes({**draft, "confirmed_team": team_id})
        # Team AI receives only the approved result. Draft model output can contain rejected edits.
        records.append({"publication": publication, "ai_internal_delta": {
            "facts_extracted": publication["key_outcomes"], "source_provider": draft["provider"],
            "timestamp": timestamp.isoformat(),
        }})
        add_provider(state, request.provider_used)
        with replace_files(updates):
            self.memory.commit(None, timestamp, "publication",
                               team_records(state, records, timestamp, previous=previous, team_id=team_id),
                               team_id=team_id)
        return publication
