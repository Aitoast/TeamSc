import hashlib
import hmac
import os
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool

from .advisories import active_leases, check_advisories, declare_lease, lease_markdown, lease_overlaps, lease_state, target_paths
from .ai_memory import Memory, catchup, empty_team_state, team_records
from .auth import DEMO_USERS, SESSION_COOKIE, AuthStore
from .conflicts import commit_record, conflict_radar, github_reports, identity, live_context
from .connectors import Connectors
from .http import HumanResponse, install_errors, origins_from
from .providers import CliAdapter, UnifiedProviderAdapter, default_adapters
from .publish import PublishGate, add_provider, load_team
from .schemas import (AdvisoryCheckRequest, ChatRequest, CliProvider, CommitReportRequest, ConfirmRequest, ConnectorRequest, FileWrite,
                      LoginRequest, PersonalChatRequest, PreviewRequest, RegisterRequest,
                      TeamChatRequest, TeamCreateRequest, TeamInviteRequest, TeamJoinRequest, WipRequest)
from .spa import install_spa
from .storage import DEFAULT_TEAM, Workspace, human_text, json_lines, now, read_lines, replace_files, team_slug
from .teams import TeamStore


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


def sync_refs(personal) -> dict:
    refs = personal.json("synced_team_ref.json") if personal else None
    if refs and isinstance(refs.get("synced_at"), str):
        return {DEFAULT_TEAM: refs}
    return refs or {}


def history_message(user: str | None, role: str, author: str, text: str,
                    provider: str | None, timestamp, synced: bool) -> dict:
    record = {"id": f"{'tmsg' if user is None else 'pmsg'}_{uuid4().hex}", "role": role,
              "content": human_text(text), "provider_used": provider, "created_at": timestamp.isoformat()}
    if user is None:
        record["author_id"] = author
    else:
        record["team_synced"] = synced
    return record


def create_app(data_root: Path | None = None,
               adapters: dict[str, UnifiedProviderAdapter] | None = None) -> FastAPI:
    if data_root is None:
        data_root = Path(os.getenv("TEAMSYNC_DATA_ROOT") or PROJECT_ROOT).expanduser()
    workspace = Workspace(data_root)
    memory = Memory(workspace.base)
    publish = PublishGate(workspace, memory)
    auth = AuthStore(workspace)
    teams = TeamStore(auth, workspace, memory)
    connectors = Connectors(workspace.base)
    providers = adapters if adapters is not None else default_adapters(connectors.root)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        auth.initialize()
        teams.initialize()
        seed(workspace, memory, demo=auth.mode == "hybrid")
        try:
            yield
        finally:
            connectors.shutdown()

    server = FastAPI(title="TeamSync AI", version="0.3", lifespan=lifespan,
                     default_response_class=HumanResponse)
    server.state.auth = auth
    server.add_middleware(CORSMiddleware, allow_origins=origins_from("TEAMSYNC_CORS_ORIGINS"),
                          allow_credentials=True, allow_methods=["GET", "POST"],
                          allow_headers=["Content-Type", "X-User-Id", "X-Team-Id", "Authorization"])
    install_errors(server)

    team = APIRouter(prefix="/api/team")
    directory = APIRouter(prefix="/api/teams")
    personal = APIRouter(prefix="/api/personal")
    accounts = APIRouter(prefix="/api/auth")

    def active_team(request: Request) -> str:
        return team_slug(request.headers.get("X-Team-Id", DEFAULT_TEAM))

    def team_access(request: Request) -> tuple[str, str | None]:
        team_id = active_team(request)
        demo_id = request.headers.get("X-User-Id")
        if (team_id == DEFAULT_TEAM and auth.mode == "hybrid" and request.method == "GET"
                and demo_id is None and "Authorization" not in request.headers
                and SESSION_COOKIE not in request.cookies):
            return team_id, None
        user = auth.user_context(request, demo_id, require_auth=team_id != DEFAULT_TEAM)
        teams.require_member(user, team_id)
        return team_id, user

    TeamAccess = Annotated[tuple[str, str | None], Depends(team_access)]

    def directory_user(request: Request) -> str:
        return auth.user_context(request, request.headers.get("X-User-Id"), require_auth=True)

    DirectoryUser = Annotated[str, Depends(directory_user)]

    def personal_team(request: Request, user: str) -> str:
        team_id = active_team(request)
        teams.require_member(user, team_id)
        return team_id

    @directory.get("")
    def list_teams(user: DirectoryUser):
        return {"teams": teams.list(user)}

    @directory.post("")
    def create_team(user: DirectoryUser, body: TeamCreateRequest):
        return {"team": teams.create(user, body)}

    @directory.get("/members")
    def list_members(user: DirectoryUser, request: Request, team_id: str | None = Query(None)):
        return teams.members(user, team_slug(team_id) if team_id is not None else active_team(request))

    @directory.post("/invites")
    def create_invite(user: DirectoryUser, body: TeamInviteRequest):
        team_slug(body.team_id)
        return teams.invite(user, body)

    @directory.post("/join")
    def join_team(user: DirectoryUser, body: TeamJoinRequest):
        return {"joined": True, "team": teams.join(user, body.invite_code)}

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
    def team_catchup(access: TeamAccess):
        team_id, _ = access
        with workspace.transaction():
            snapshot = memory.latest(team_id=team_id)
            return snapshot.json("catchup_brief.json") if snapshot else catchup(empty_team_state(), [], None)

    def record_commits(team_id: str, reports: list[tuple[CommitReportRequest, str, str]]):
        with workspace.transaction():
            timestamp = now()
            previous = memory.latest(team_id=team_id)
            existing = previous.lines("commits.jsonl") if previous else []
            by_identity = {identity(commit): commit for commit in existing}
            accepted = []
            changed = 0
            for report, user, name in reports:
                commit = commit_record(report, user, name, timestamp.isoformat())
                key = identity(commit)
                current = by_identity.get(key)
                if current is not None:
                    # A manual report can enrich metadata already sent by an automatic hook.
                    merged = {**current, "summary": commit["summary"] or current["summary"]}
                    for field in ("touched_files", "interface_changes"):
                        merged[field] = list(dict.fromkeys([*current[field], *commit[field]]))
                    if merged == current:
                        accepted.append(current)
                        continue
                    commit = {**merged, "recorded_at": commit["recorded_at"]}
                    del by_identity[key]
                by_identity[key] = commit
                changed += 1
                accepted.append(commit)
            if not changed:
                return accepted, conflict_radar(previous, team_id), 0
            state, publications = load_team(previous)
            for report, _, _ in reports:
                add_provider(state, report.provider)
            records = team_records(state, publications, timestamp, previous=previous, team_id=team_id,
                                   commits=list(by_identity.values()))
            memory.commit(None, timestamp, "commits", records, team_id=team_id)
            return accepted, records["conflict_radar.json"], changed

    @team.post("/commits")
    def report_commit(access: TeamAccess, body: CommitReportRequest):
        team_id, user = access
        profile = auth.user(user)
        commits, radar, added = record_commits(team_id, [(body, user, profile["name"] if profile else user)])
        return {"commit": commits[0], "conflict_radar": radar, "catchup_refreshed": bool(added)}

    @team.post("/commits/webhook")
    async def github_webhook(request: Request, team_id: str | None = Query(None)):
        secret = os.getenv("TEAMSYNC_GITHUB_WEBHOOK_SECRET")
        if not secret:
            raise HTTPException(503, "GitHub webhook is not configured.")
        payload = await request.body()
        signature = request.headers.get("X-Hub-Signature-256", "").encode("utf-8")
        expected = b"sha256=" + hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest().encode("ascii")
        if not hmac.compare_digest(signature, expected):
            raise HTTPException(401, "Invalid webhook signature.")
        target = team_slug(team_id) if team_id is not None else active_team(request)

        def record_push():
            teams.name(target)
            reports = github_reports(payload) if request.headers.get("X-GitHub-Event", "push") == "push" else []
            _, radar, added = record_commits(target, reports)
            return {"commits_recorded": added, "conflict_radar": radar, "catchup_refreshed": bool(added)}

        return await run_in_threadpool(record_push)

    @team.get("/conflicts")
    def team_conflicts(access: TeamAccess):
        team_id, _ = access
        with workspace.transaction():
            return conflict_radar(memory.latest(team_id=team_id), team_id)

    @team.get("/live-context")
    def team_live_context(access: TeamAccess):
        team_id, _ = access
        name = teams.name(team_id)
        with workspace.transaction():
            snapshot = memory.latest(team_id=team_id)
            result = live_context(team_id, name, snapshot)
            section = lease_markdown(active_leases(lease_state(snapshot), now()))
            if section:
                result["markdown"] += "\n" + section
            if snapshot is not None:
                result["updated_at"] = snapshot.json("manifest.json")["created_at"]
            return result

    @team.get("/wip")
    def team_wip(access: TeamAccess):
        team_id, _ = access
        with workspace.transaction():
            state = lease_state(memory.latest(team_id=team_id))
            return {"team_id": team_id, "updated_at": state["updated_at"], "leases": active_leases(state, now())}

    @team.post("/wip")
    def update_team_wip(access: TeamAccess, body: WipRequest):
        team_id, user = access
        paths = target_paths(body.target_files)
        profile = auth.user(user)
        with workspace.transaction():
            timestamp = now()
            previous = memory.latest(team_id=team_id)
            leases = lease_state(previous)
            active = active_leases(leases, timestamp)
            others = [lease for lease in active if lease["user_id"] != user]
            lease = declare_lease(body, paths, user, profile["name"] if profile else user, timestamp)
            updated = [*others, lease] if lease is not None else others
            if lease is not None or any(item["user_id"] == user for item in leases["leases"]):
                state, publications = load_team(previous)
                records = team_records(state, publications, timestamp, previous=previous, team_id=team_id,
                                       wip={"updated_at": timestamp.isoformat(), "leases": updated})
                if previous is not None:
                    records["catchup_brief.json"] = previous.json("catchup_brief.json")
                memory.commit(None, timestamp, "wip", records, team_id=team_id)
            return {"lease": lease, "active_leases": updated, "overlaps": lease_overlaps(paths, others, user)}

    @team.post("/advisories/check")
    def team_advisory_check(access: TeamAccess, body: AdvisoryCheckRequest):
        team_id, user = access
        paths = target_paths(body.target_files)
        with workspace.transaction():
            timestamp = now()
            snapshot = memory.latest(team_id=team_id)
            return check_advisories(team_id, user, paths, active_leases(lease_state(snapshot), timestamp),
                                    conflict_radar(snapshot, team_id), timestamp)

    @team.get("/feed")
    def team_feed(access: TeamAccess):
        team_id, _ = access
        with workspace.transaction():
            _, records = load_team(memory.latest(team_id=team_id))
            return {"items": [record["publication"] for record in reversed(records)]}

    @team.get("/files")
    def team_files(access: TeamAccess):
        team_id, _ = access
        with workspace.transaction():
            return {"root": "team", "files": workspace.list(None, team_id=team_id)}

    @personal.get("/files")
    def personal_files(user: User):
        with workspace.transaction():
            return {"root": "personal", "user_id": user, "files": workspace.list(user)}

    def file_content(user: str | None, path: str, team_id: str = DEFAULT_TEAM):
        with workspace.transaction():
            target, content = workspace.read(user, path, team_id=team_id)
            return {"path": path, "content": content, "updated_at": workspace.updated_at(target)}

    @team.get("/files/content")
    def team_file(access: TeamAccess, path: str = Query()):
        return file_content(None, path, access[0])

    @personal.get("/files/content")
    def personal_file(user: User, path: str = Query()):
        return file_content(user, path)

    def save_file(user: str | None, request: FileWrite, team_id: str = DEFAULT_TEAM):
        with workspace.transaction():
            return {"path": request.path, "saved": True,
                    "updated_at": workspace.write(user, request.path, request.content, team_id=team_id)}

    @team.post("/files/content")
    def save_team_file(access: TeamAccess, request: FileWrite):
        return save_file(None, request, access[0])

    @personal.post("/files/content")
    def save_personal_file(user: User, request: FileWrite):
        return save_file(user, request)

    @team.get("/chat/history")
    def team_history(access: TeamAccess):
        with workspace.transaction():
            return {"messages": read_lines(workspace.history_path(None, team_id=access[0]))}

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
            lock_scope = scope.split(":", 1)[1] if scope.startswith(("user:", "publish:")) else scope
            with connectors.locks[lock_scope, provider]:
                return adapter.invoke(context, prompt, attachments)
        return adapter.invoke(context, prompt, attachments)

    def chat(author: str, user: str | None, request: ChatRequest, team_id: str | None, *, private_only: bool = False):
        started = now()
        workspace_team = team_id if team_id is not None else DEFAULT_TEAM
        if private_only:
            scope = f"user:{author}"
        elif user is None:
            scope = "team" if workspace_team == DEFAULT_TEAM else f"team:{workspace_team}"
        else:
            scope = f"user:{user}"
        with workspace.transaction():
            team_snapshot = memory.latest(team_id=team_id) if team_id is not None else None
            private = memory.latest(user) if user is not None else None
            brief = team_snapshot.json("catchup_brief.json") if team_snapshot else None
            attachments = {path: workspace.read(user, path, team_id=workspace_team)[1]
                           for path in request.context_files}
            if user is None and not request.context_files:
                for entry in workspace.list(None, team_id=workspace_team):
                    if not entry["is_dir"]:
                        try:
                            attachments[entry["path"]] = workspace.read(None, entry["path"], team_id=workspace_team)[1]
                        except HTTPException as error:
                            if error.status_code != 415:
                                raise
            context = {"operation": "team" if user is None else "personal", "scope": scope, "team_brief": brief}
            if private_only:
                context.update({"private_only": True, "team_id": workspace_team})
            if team_snapshot is not None:
                radar = conflict_radar(team_snapshot, workspace_team)
                context["conflict_radar"] = {key: value for key, value in radar.items() if key != "recent_commits"}
            if private is not None:
                context["previous_turns"] = private.lines("turns.jsonl")[-8:]
                context["working_memory"] = private.json("working_memory.json")
                context["last_team_sync"] = sync_refs(private).get(team_id, {})
        result = invoke(request.provider, context, request.message, attachments)
        output = result.human_output

        if private_only:
            reply = history_message(None, "assistant", "team-ai", output.summary_markdown,
                                    request.provider, now(), False)
            return {"message": reply, "catchup_refreshed": False, "private_only": True}

        with workspace.transaction():
            timestamp = now()
            synced = team_snapshot is not None
            prompt = history_message(user, "user", author, request.message, None, started, synced)
            reply = history_message(user, "assistant", "team-ai", output.summary_markdown,
                                    request.provider, timestamp, synced)
            history = workspace.history_path(user, team_id=workspace_team)
            messages = [*read_lines(history), prompt, reply]
            delta = {**result.ai_internal_delta, "source_provider": request.provider, "timestamp": timestamp.isoformat()}
            if user is None:
                previous = memory.latest(team_id=workspace_team)
                state, publications = load_team(previous)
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
                records = team_records(state, publications, timestamp, previous=previous, team_id=workspace_team)
                response = {"message": reply, "catchup_refreshed": True, "private_only": False}
            else:
                private = memory.latest(user)
                refs = sync_refs(private)
                synced_ref = refs.get(team_id, {})
                if synced and (not synced_ref or synced_ref["synced_at"] <= started.isoformat()):
                    refs[team_id] = {**team_snapshot.ref, "synced_at": started.isoformat(),
                                     "publication_count": len(team_snapshot.lines("published_results.jsonl"))}
                turns = private.lines("turns.jsonl") if private else []
                turns.append({"user": prompt, "assistant": reply, "ai_internal_delta": delta})
                records = {"turns.jsonl": turns, "working_memory.json": delta, "synced_team_ref.json": refs or None}
                count = len(team_snapshot.lines("published_results.jsonl")) if synced else 0
                notice = f"팀 최신 공유 결과 {count}건을 반영해 응답했습니다." if synced else None
                response = {"message": reply, "team_sync_notice": notice}
            with replace_files({history: json_lines(messages)}):
                memory.commit(user, timestamp, "chat", records, team_id=workspace_team)
            return response

    @team.post("/chat")
    def team_chat(access: TeamAccess, request: TeamChatRequest, response: Response):
        team_id, user = access
        if request.private_only:
            response.headers["Cache-Control"] = "no-store"
        return chat(user, None, request, team_id, private_only=request.private_only)

    @personal.post("/chat")
    def personal_chat(user: User, request: Request, body: PersonalChatRequest):
        team_id = personal_team(request, user) if body.include_team_sync else None
        return chat(user, user, body, team_id)

    @personal.get("/sync-status")
    def sync_status(user: User, request: Request):
        team_id = personal_team(request, user)
        with workspace.transaction():
            snapshot = memory.latest(team_id=team_id)
            _, records = load_team(snapshot)
            synced_ref = sync_refs(memory.latest(user)).get(team_id, {})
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
    def confirm_publication(user: User, request: Request, body: ConfirmRequest):
        team_id = personal_team(request, user)
        with workspace.transaction():
            profile = auth.user(user)
            publication = publish.confirm(user, profile["name"] if profile else user, body, team_id=team_id)
            return {"publication": publication, "team_feed_updated": True}

    server.include_router(team)
    server.include_router(directory)
    server.include_router(personal)
    server.include_router(accounts)
    dist = Path(os.getenv("TEAMSYNC_FRONTEND_DIST") or PROJECT_ROOT / "frontend" / "dist").expanduser()
    install_spa(server, dist, workspace.base, connectors.root)
    return server


app = create_app()
