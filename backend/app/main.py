import os
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware

from .ai_memory import Memory, catchup, empty_team_state, team_records
from .auth import DEMO_USERS, AuthStore
from .connectors import Connectors
from .http import HumanResponse, install_errors, origins_from
from .providers import CliAdapter, UnifiedProviderAdapter, default_adapters
from .publish import PublishGate, add_provider, load_team
from .schemas import (ChatRequest, CliProvider, ConfirmRequest, ConnectorRequest, FileWrite,
                      LoginRequest, PersonalChatRequest, PreviewRequest, RegisterRequest)
from .storage import Workspace, human_text, json_lines, now, read_lines, replace_files


PROJECT_ROOT = Path(__file__).resolve().parents[2]


def user_context(request: Request, x_user_id: Annotated[str | None, Header()] = None) -> str:
    return request.app.state.auth.user_context(request, x_user_id)


User = Annotated[str, Depends(user_context)]


def seed(workspace: Workspace, memory: Memory, *, demo: bool) -> None:
    with workspace.transaction():
        if memory.latest() or workspace.list(None):
            return
        timestamp = now()
        state = empty_team_state()
        state["decisions"] = ["개인 작업 공간과 팀 공간을 분리하고 승인한 결과만 공유합니다."]
        add_provider(state, "mock")
        publication = {
            "id": "pub_001", "author_id": "jsh", "author_name": DEMO_USERS[0]["name"],
            "title": "TeamSync AI 팀 작업 공간 소개", "summary_markdown":
                "팀 브리핑과 공유 결과는 Team Hub에서 확인하고, 개인 작업은 Personal Studio에서 시작합니다.",
            "key_outcomes": ["팀 협업 공간 준비 완료"], "attached_files": ["project_brief.md"],
            "provider_used": "mock", "published_at": timestamp.isoformat(),
        }
        updates = {
            workspace.path(None, "project_brief.md"):
                "# TeamSync AI\n\n팀원은 각자 선택한 AI와 작업하고, 승인한 결과를 팀에 공유합니다.\n",
            workspace.path(None, "architecture_notes.md"):
                "# Architecture Notes\n\nPersonal workspaces and shared team files have separate access scopes.\n",
        }
        for demo_user in DEMO_USERS if demo else []:
            target = workspace.path(demo_user["id"], "scratchpad.md")
            if not target.exists():
                updates[target] = f"# {demo_user['name']} 작업 노트\n\n개인 작업을 여기에 정리하세요.\n"
        records = [{"publication": publication, "ai_internal_delta": {"source_provider": "mock"}}]
        with replace_files({path: value.encode("utf-8") for path, value in updates.items()}):
            memory.commit(None, timestamp, "seed", team_records(state, records, timestamp))


def latest_sync(personal) -> dict:
    if personal is None:
        return {}
    return personal.json("synced_team_ref.json") or {}


def history_message(user: str | None, role: str, author: str, text: str,
                    provider: str | None, timestamp, synced: bool) -> dict:
    record = {"id": f"{'tmsg' if user is None else 'pmsg'}_{uuid4().hex}", "role": role,
              "content": human_text(text), "provider_used": provider, "created_at": timestamp.isoformat()}
    if user is None:
        record["author_id"] = author
    else:
        record["team_synced"] = synced
    return record


def create_app(data_root: Path = PROJECT_ROOT,
               adapters: dict[str, UnifiedProviderAdapter] | None = None) -> FastAPI:
    workspace = Workspace(data_root)
    memory = Memory(workspace.base)
    publish = PublishGate(workspace, memory)
    auth = AuthStore(workspace)
    connectors = Connectors(workspace.base)
    providers = adapters if adapters is not None else default_adapters(connectors.root)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        auth.initialize()
        seed(workspace, memory, demo=auth.mode == "hybrid")
        try:
            yield
        finally:
            connectors.shutdown()

    server = FastAPI(title="TeamSync AI", version="0.2", lifespan=lifespan,
                     default_response_class=HumanResponse)
    server.state.auth = auth
    server.add_middleware(CORSMiddleware, allow_origins=origins_from("TEAMSYNC_CORS_ORIGINS"),
                          allow_credentials=True, allow_methods=["GET", "POST"],
                          allow_headers=["Content-Type", "X-User-Id", "Authorization"])
    install_errors(server)

    team = APIRouter(prefix="/api/team")
    personal = APIRouter(prefix="/api/personal")
    accounts = APIRouter(prefix="/api/auth")

    @accounts.get("/me")
    def me(request: Request, response: Response):
        response.headers["Cache-Control"] = "no-store"
        return auth.state(auth.session_user(request))

    @accounts.post("/register")
    def register(body: RegisterRequest, request: Request, response: Response):
        return auth.start_session(request, response, auth.register(body))

    @accounts.post("/login")
    def login(body: LoginRequest, request: Request, response: Response):
        return auth.start_session(request, response, auth.login(body))

    @accounts.post("/logout")
    def logout(request: Request, response: Response):
        auth.logout(request, response)
        return {"logged_out": True}

    @server.get("/api/health")
    def health():
        return {"status": "ok", "server_time": now().isoformat(), "herdr_env": os.getenv("HERDR_ENV") == "1",
                "providers": [adapter.health_check() for adapter in providers.values()], "demo_users": auth.users()}

    @personal.get("/connectors")
    def list_connectors(user: User, response: Response):
        response.headers["Cache-Control"] = "no-store"
        return connectors.list(user)

    @personal.post("/connectors/login/start")
    def start_connector_login(user: User, body: ConnectorRequest, response: Response):
        response.headers["Cache-Control"] = "no-store"
        return connectors.start(user, body.provider)

    @personal.get("/connectors/login/status")
    def connector_login_status(user: User, response: Response, provider: CliProvider = Query()):
        response.headers["Cache-Control"] = "no-store"
        return connectors.status(user, provider)

    @personal.post("/connectors/disconnect")
    def disconnect_connector(user: User, body: ConnectorRequest):
        return connectors.disconnect(user, body.provider)

    @team.get("/catchup")
    def team_catchup():
        with workspace.transaction():
            snapshot = memory.latest()
            return snapshot.json("catchup_brief.json") if snapshot else catchup(empty_team_state(), [], None)

    @team.get("/feed")
    def team_feed():
        with workspace.transaction():
            _, records = load_team(memory.latest())
            return {"items": [record["publication"] for record in reversed(records)]}

    @team.get("/files")
    def team_files():
        with workspace.transaction():
            return {"root": "team", "files": workspace.list(None)}

    @personal.get("/files")
    def personal_files(user: User):
        with workspace.transaction():
            return {"root": "personal", "user_id": user, "files": workspace.list(user)}

    def file_content(user: str | None, path: str):
        with workspace.transaction():
            target, content = workspace.read(user, path)
            return {"path": path, "content": content, "updated_at": workspace.updated_at(target)}

    @team.get("/files/content")
    def team_file(path: str = Query()):
        return file_content(None, path)

    @personal.get("/files/content")
    def personal_file(user: User, path: str = Query()):
        return file_content(user, path)

    def save_file(user: str | None, request: FileWrite):
        with workspace.transaction():
            return {"path": request.path, "saved": True,
                    "updated_at": workspace.write(user, request.path, request.content)}

    @team.post("/files/content")
    def save_team_file(_user: User, request: FileWrite):
        return save_file(None, request)

    @personal.post("/files/content")
    def save_personal_file(user: User, request: FileWrite):
        return save_file(user, request)

    @team.get("/chat/history")
    def team_history():
        with workspace.transaction():
            return {"messages": read_lines(workspace.history_path(None))}

    @personal.get("/chat/history")
    def personal_history(user: User):
        with workspace.transaction():
            return {"user_id": user, "messages": read_lines(workspace.history_path(user))}

    def invoke(provider: str, context: dict, prompt: str, attachments: dict[str, str]):
        adapter = providers.get(provider)
        if adapter is None:
            raise HTTPException(503, "The selected provider is unavailable.")
        if isinstance(adapter, CliAdapter) and adapter.profiles_root is not None:
            scope = context["scope"]
            user = scope.split(":", 1)[-1]
            with connectors.locks[user, provider]:
                return adapter.invoke(context, prompt, attachments)
        return adapter.invoke(context, prompt, attachments)

    def chat(author: str, user: str | None, request: ChatRequest, include_team: bool):
        started = now()
        scope = "team" if user is None else f"user:{user}"
        with workspace.transaction():
            team_snapshot = memory.latest() if include_team else None
            private = memory.latest(user) if user is not None else None
            brief = team_snapshot.json("catchup_brief.json") if team_snapshot else None
            attachments = {path: workspace.read(user, path)[1] for path in request.context_files}
            if user is None and not request.context_files:
                for entry in workspace.list(None):
                    if not entry["is_dir"]:
                        try:
                            attachments[entry["path"]] = workspace.read(None, entry["path"])[1]
                        except HTTPException as error:
                            if error.status_code != 415:
                                raise
            context = {"operation": "team" if user is None else "personal", "scope": scope, "team_brief": brief}
            if private is not None:
                context["previous_turns"] = private.lines("turns.jsonl")[-8:]
                context["working_memory"] = private.json("working_memory.json")
                context["last_team_sync"] = latest_sync(private)
        result = invoke(request.provider, context, request.message, attachments)
        output = result.human_output

        with workspace.transaction():
            timestamp = now()
            synced = team_snapshot is not None
            prompt = history_message(user, "user", author, request.message, None, started, synced)
            reply = history_message(user, "assistant", "team-ai", output.summary_markdown,
                                    request.provider, timestamp, synced)
            history = workspace.history_path(user)
            messages = [*read_lines(history), prompt, reply]
            delta = {**result.ai_internal_delta, "source_provider": request.provider, "timestamp": timestamp.isoformat()}
            if user is None:
                state, publications = load_team(memory.latest())
                state["latest_summary"] = reply["content"]
                state["latest_delta"] = delta
                state["decisions"] = list(dict.fromkeys([*state["decisions"], *output.decisions]))
                tasks = {task["id"]: task for task in state["open_tasks"]}
                for task in output.open_tasks:
                    if task.status.casefold() in {"completed", "done", "closed", "cancelled"}:
                        tasks.pop(task.id, None)
                    else:
                        tasks[task.id] = task.model_dump()
                state["open_tasks"] = list(tasks.values())
                add_provider(state, request.provider)
                records = team_records(state, publications, timestamp)
                response = {"message": reply, "catchup_refreshed": True}
            else:
                private = memory.latest(user)
                synced_ref = latest_sync(private)
                if synced and (not synced_ref or synced_ref["synced_at"] <= started.isoformat()):
                    synced_ref = {**team_snapshot.ref, "synced_at": started.isoformat(),
                                  "publication_count": len(team_snapshot.lines("published_results.jsonl"))}
                turns = private.lines("turns.jsonl") if private else []
                turns.append({"user": prompt, "assistant": reply, "ai_internal_delta": delta})
                records = {"turns.jsonl": turns, "working_memory.json": delta, "synced_team_ref.json": synced_ref or None}
                count = len(team_snapshot.lines("published_results.jsonl")) if synced else 0
                notice = f"팀 최신 공유 결과 {count}건을 반영해 응답했습니다." if synced else None
                response = {"message": reply, "team_sync_notice": notice}
            with replace_files({history: json_lines(messages)}):
                memory.commit(user, timestamp, "chat", records)
            return response

    @team.post("/chat")
    def team_chat(user: User, request: ChatRequest):
        return chat(user, None, request, True)

    @personal.post("/chat")
    def personal_chat(user: User, request: PersonalChatRequest):
        return chat(user, user, request, request.include_team_sync)

    @personal.get("/sync-status")
    def sync_status(user: User):
        with workspace.transaction():
            snapshot = memory.latest()
            _, records = load_team(snapshot)
            synced_ref = latest_sync(memory.latest(user))
            unread = max(0, len(records) - synced_ref.get("publication_count", 0))
            return {"user_id": user, "has_new_team_updates": unread > 0, "unread_publication_count": unread,
                    "last_synced_at": synced_ref.get("synced_at"),
                    "latest_team_update_at": snapshot.json("manifest.json")["created_at"] if snapshot else None}

    @personal.post("/publish/preview")
    def preview_publication(user: User, request: PreviewRequest):
        with workspace.transaction():
            attachments = {path: workspace.read(user, path)[1] for path in request.attached_files}
        title = request.title
        if not title.strip():
            note_line = next((line.strip() for line in request.note.splitlines() if line.strip()), "")
            note_title = re.sub(r"^(?:#{1,6}|[-*+]|\d+[.)])\s+", "", note_line)
            first_file = next(iter(attachments), "")
            title = note_title or Path(first_file).name or "개인 작업 공유 결과"
        context = {"operation": "publish", "scope": f"publish:{user}", "title": human_text(title)}
        result = invoke(request.provider, context, request.note, attachments)
        with workspace.transaction():
            return publish.stage(user, request.provider, context["title"], attachments, result)

    @personal.post("/publish/confirm")
    def confirm_publication(user: User, request: ConfirmRequest):
        with workspace.transaction():
            profile = auth.user(user)
            publication = publish.confirm(user, profile["name"] if profile else user, request)
            return {"publication": publication, "team_feed_updated": True}

    server.include_router(team)
    server.include_router(personal)
    server.include_router(accounts)
    return server


app = create_app()
